import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";

const JsonCodec = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeUnknownEffect(JsonCodec);
const decodeJsonOption = Schema.decodeUnknownOption(JsonCodec);

export class MelisRpcError extends Schema.TaggedError<
  MelisRpcError,
  { readonly brand: unique symbol }
>()("MelisRpcError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Melis RPC ${this.operation} failed: ${this.detail}`;
  }
}

export interface MelisCapabilitiesReport {
  readonly os: string;
  readonly arch: string;
  readonly recommendedBackend: string;
  readonly availableBackends?: ReadonlyArray<string> | null;
  readonly appleContainer: boolean;
  readonly appleContainerVersion?: string;
  readonly bwrap: boolean;
  readonly nsjail: boolean;
  readonly cgroupV2: boolean;
  readonly multiUid: boolean;
  readonly rootfsReady?: Readonly<Record<string, boolean>>;
  readonly notes?: ReadonlyArray<string>;
}

export interface MelisCollectedArtifact {
  readonly relPath: string;
  readonly hostPath: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly mimeType?: string;
}

export interface MelisHarnessEvent {
  readonly kind:
    | "turn.started"
    | "text.delta"
    | "reasoning.delta"
    | "tool.started"
    | "tool.finished"
    | "meter"
    | "transcript.edited"
    | "artifacts.collected"
    | "turn.completed"
    | "error";
  readonly sessionId?: string;
  readonly turnId?: string;
  readonly step?: number;
  readonly delta?: string;
  readonly callId?: string;
  readonly toolName?: string;
  readonly command?: string;
  readonly output?: string;
  readonly exitCode?: number;
  readonly durationMs?: number;
  readonly meterLine?: string;
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly total_tokens?: number;
  };
  readonly artifacts?: ReadonlyArray<MelisCollectedArtifact>;
  readonly error?: string;
}

export interface MelisRpcClient {
  readonly call: <T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs?: number,
  ) => Effect.Effect<T, MelisRpcError>;
  readonly subscribeEvents: (listener: (event: MelisHarnessEvent) => void) => () => void;
}

export const resolveMelisBinaryPath = Effect.fn("MelisRpc.resolveBinaryPath")(function* (
  configuredPath: string | undefined,
) {
  const trimmed = configuredPath?.trim();
  if (trimmed && trimmed !== "melis") {
    return trimmed;
  }
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const sibling = pathService.join(pathService.dirname(process.execPath), "melis");
  const exists = yield* fs.exists(sibling).pipe(Effect.orElseSucceed(() => false));
  return exists ? sibling : "melis";
});

export const makeMelisRpcClient = Effect.fn("MelisRpc.connect")(function* (options: {
  readonly binaryPath?: string;
  readonly dataDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scope = yield* Effect.scope;
  const bin = yield* resolveMelisBinaryPath(options.binaryPath);
  const rawArgs = ["rpc", ...(options.dataDir ? ["--data-dir", options.dataDir] : [])];
  const env = options.env ?? (yield* HostProcess.Environment);
  const spawnCmd = yield* resolveSpawnCommand(bin, rawArgs, { env }).pipe(
    Effect.mapError(
      (cause) =>
        new MelisRpcError({
          operation: "spawn",
          detail: `Failed to resolve ${bin}`,
          cause,
        }),
    ),
  );

  const child = yield* spawner
    .spawn(
      ChildProcess.make(spawnCmd.command, spawnCmd.args, {
        env,
        extendEnv: false,
        shell: spawnCmd.shell,
        stdin: { stream: "pipe", endOnDone: false },
      }),
    )
    .pipe(
      Effect.mapError(
        (cause) =>
          new MelisRpcError({
            operation: "spawn",
            detail: `Failed to spawn ${bin}`,
            cause,
          }),
      ),
    );

  const outgoing = yield* Queue.unbounded<Uint8Array>();
  const pending = new Map<string, Deferred.Deferred<unknown, MelisRpcError>>();
  const listeners = new Set<(ev: MelisHarnessEvent) => void>();
  let nextId = 1;
  let closed = false;

  const failAllPending = (detail: string) =>
    Effect.forEach(
      Array.from(pending.entries()),
      ([id, deferred]) => {
        pending.delete(id);
        return Deferred.fail(deferred, new MelisRpcError({ operation: "connection", detail })).pipe(
          Effect.asVoid,
        );
      },
      { discard: true },
    );

  yield* Scope.addFinalizer(
    scope,
    Effect.gen(function* () {
      closed = true;
      yield* Queue.shutdown(outgoing);
      yield* failAllPending("melis rpc session closed");
      yield* child.kill().pipe(Effect.ignore);
    }).pipe(Effect.uninterruptible),
  );

  // Pump outgoing lines to child stdin
  yield* Stream.fromQueue(outgoing).pipe(
    Stream.run(child.stdin),
    Effect.ignore,
    Effect.forkIn(scope, { startImmediately: true }),
  );

  // Drain stderr so child never blocks
  yield* child.stderr.pipe(
    Stream.runDrain,
    Effect.ignore,
    Effect.forkIn(scope, { startImmediately: true }),
  );

  // Read NDJSON frames from child stdout
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let lineBuffer = "";

  const handleLine = Effect.fn("MelisRpc.handleLine")(function* (rawLine: string) {
    const line = rawLine.trim();
    if (!line) return;
    const parsedOpt = decodeJsonOption(line);
    if (parsedOpt._tag !== "Some") return;
    const parsed = parsedOpt.value;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const rec = parsed as Record<string, unknown>;

    if (rec.event === "harness.event" && rec.data && typeof rec.data === "object") {
      const ev = rec.data as MelisHarnessEvent;
      for (const listener of listeners) {
        listener(ev);
      }
      return;
    }

    if (typeof rec.id === "string") {
      const deferred = pending.get(rec.id);
      if (!deferred) return;
      pending.delete(rec.id);
      if (rec.ok === true) {
        yield* Deferred.succeed(deferred, rec.result);
      } else {
        yield* Deferred.fail(
          deferred,
          new MelisRpcError({
            operation: "rpc",
            detail: typeof rec.error === "string" ? rec.error : "unknown RPC error",
          }),
        );
      }
    }
  });

  yield* child.stdout.pipe(
    Stream.runForEach((chunk) =>
      Effect.gen(function* () {
        lineBuffer += decoder.decode(chunk, { stream: true });
        let nl = lineBuffer.indexOf("\n");
        while (nl !== -1) {
          const line = lineBuffer.slice(0, nl);
          lineBuffer = lineBuffer.slice(nl + 1);
          nl = lineBuffer.indexOf("\n");
          yield* handleLine(line);
        }
      }),
    ),
    Effect.ensuring(
      Effect.gen(function* () {
        closed = true;
        yield* failAllPending("melis rpc process exited");
      }),
    ),
    Effect.ignore,
    Effect.forkIn(scope, { startImmediately: true }),
  );

  const call = <T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs = 30_000,
  ): Effect.Effect<T, MelisRpcError> =>
    Effect.gen(function* () {
      if (closed) {
        return yield* new MelisRpcError({
          operation: method,
          detail: "melis rpc process is not running",
        });
      }
      const id = String(nextId++);
      const deferred = yield* Deferred.make<unknown, MelisRpcError>();
      pending.set(id, deferred);

      const line = yield* encodeJson({
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new MelisRpcError({
              operation: method,
              detail: "Failed to encode RPC request",
              cause,
            }),
        ),
      );
      const offered = yield* Queue.offer(outgoing, encoder.encode(`${line}\n`));
      if (!offered) {
        pending.delete(id);
        return yield* new MelisRpcError({
          operation: method,
          detail: "RPC outgoing queue is closed",
        });
      }

      const awaitResult = Deferred.await(deferred).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            pending.delete(id);
          }),
        ),
      );

      if (timeoutMs > 0) {
        const res = yield* awaitResult.pipe(
          Effect.timeoutOption(Duration.millis(timeoutMs)),
        );
        if (res._tag === "None") {
          pending.delete(id);
          return yield* new MelisRpcError({
            operation: method,
            detail: `timed out after ${timeoutMs}ms`,
          });
        }
        return res.value as T;
      }

      return (yield* awaitResult) as T;
    });

  return {
    call,
    subscribeEvents: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } satisfies MelisRpcClient;
});
