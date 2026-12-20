import {
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  TrimmedNonEmptyString,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
} from "@t3tools/provider-core/server/adapterDriver";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  readMelisLlmProviders,
  resolveActiveMelisProfile,
  splitMelisModelSlug,
  type MelisLlmProviderConfig,
  type MelisSettings,
} from "../settings.ts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { resolveMelisProviderApiKey } from "./status.ts";
import { MelisProviderCapabilities } from "./capabilities.ts";
import {
  makeMelisRpcClient,
  type MelisCollectedArtifact,
  type MelisHarnessEvent,
} from "./rpc.ts";

export const MELIS_PROVIDER = ProviderDriverKind.make("melis");

export type MelisAdapterDriverEnv =
  | ProviderHost.ProviderHost
  | IdAllocator.IdAllocatorV2
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

type PositiveIntType = typeof PositiveInt.Type;
type NonNegativeIntType = typeof NonNegativeInt.Type;

interface ActiveTurnContext {
  readonly threadId: ProviderAdapter.ProviderAdapterTurnInput["threadId"];
  readonly runId: ProviderAdapter.ProviderAdapterTurnInput["runId"];
  readonly runOrdinal: PositiveIntType;
  readonly attemptId: ProviderAdapter.ProviderAdapterTurnInput["attemptId"];
  readonly rootNodeId: ProviderAdapter.ProviderAdapterTurnInput["rootNodeId"];
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly assistantMessageId: MessageId;
  readonly assistantItemId: TurnItemId;
  readonly assistantItemOrdinal: NonNegativeIntType;
  readonly startedAt: DateTime.Utc;
  assistantText: string;
  itemOrdinal: number;
  readonly toolItems: Map<
    string,
    {
      readonly itemId: TurnItemId;
      readonly ordinal: NonNegativeIntType;
      readonly startedAt: DateTime.Utc;
      readonly command: string;
    }
  >;
}

const makePositiveInt = (value: number): PositiveIntType =>
  PositiveInt.make(Math.max(1, Math.floor(value)));

const makeNonNegativeInt = (value: number): NonNegativeIntType =>
  NonNegativeInt.make(Math.max(0, Math.floor(value)));

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatArtifactsSummary(artifacts: ReadonlyArray<MelisCollectedArtifact>): string {
  const lines = artifacts.map(
    (a) => `- \`${a.relPath}\` (${formatBytes(a.sizeBytes)}) -> \`${a.hostPath}\``,
  );
  return `\n\n### Collected Sandbox Artifacts\n${lines.join("\n")}`;
}

export const MelisAdapterDriver: ProviderAdapterDriver<MelisSettings, MelisAdapterDriverEnv> = {
  create: Effect.fn("MelisAdapterDriver.create")(function* ({
    instanceId,
    environment,
    config,
  }) {
    const host = yield* ProviderHost.ProviderHost;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const processEnv = yield* mergeProviderInstanceEnvironment(environment).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterDriverCreateError({
            driver: MELIS_PROVIDER,
            instanceId,
            detail: "Failed to merge Melis provider environment.",
            cause,
          }),
      ),
    );
    const melisDataDir = pathService.join(host.paths.providerStatusCacheDir, "melis");

    const getCapabilities = Effect.fn("MelisAdapter.getCapabilities")(function* () {
      return MelisProviderCapabilities;
    });

    const planSelectionTransition = Effect.fn("MelisAdapter.planSelectionTransition")(function* () {
      return turnScopedSelectionTransition();
    });

    return ProviderAdapter.ProviderAdapter.of({
      instanceId,
      driver: MELIS_PROVIDER,
      getCapabilities,
      planSelectionTransition,
      openSession: Effect.fn("MelisAdapter.openSession")(function* (input) {
        const rpc = yield* makeMelisRpcClient({
          binaryPath: config.binaryPath,
          dataDir: melisDataDir,
          env: processEnv,
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, pathService),
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver: MELIS_PROVIDER,
                providerSessionId: input.providerSessionId,
                cause,
              }),
          ),
        );

        yield* rpc.call("initialize").pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver: MELIS_PROVIDER,
                providerSessionId: input.providerSessionId,
                cause,
              }),
          ),
        );

        const eventQueue = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
        const now = yield* DateTime.now;
        const cwdValue = TrimmedNonEmptyString.make(input.runtimePolicy.cwd?.trim() || "/");
        const modelValue = input.modelSelection.model.trim()
          ? TrimmedNonEmptyString.make(input.modelSelection.model.trim())
          : null;

        const providerSession: OrchestrationV2ProviderSession = {
          id: input.providerSessionId,
          driver: MELIS_PROVIDER,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: cwdValue,
          model: modelValue,
          capabilities: MelisProviderCapabilities,
          extensionStatuses: [],
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };

        const nativeSessions = new Map<string, string>();
        const activeTurns = new Map<string, ActiveTurnContext>();

        const emit = (event: ProviderAdapter.ProviderAdapterEvent) => {
          Queue.offerUnsafe(eventQueue, event);
        };

        const emitAssistantMessage = (ctx: ActiveTurnContext, ts: DateTime.Utc, streaming: boolean) => {
          const msg: OrchestrationV2ConversationMessage = {
            id: ctx.assistantMessageId,
            threadId: ctx.threadId,
            runId: ctx.runId,
            nodeId: ctx.rootNodeId,
            role: "assistant",
            text: ctx.assistantText,
            attachments: [],
            streaming,
            createdBy: "agent",
            creationSource: "provider",
            createdAt: ctx.startedAt,
            updatedAt: ts,
          };
          emit({ type: "message.updated", driver: MELIS_PROVIDER, message: msg });
          const item: OrchestrationV2TurnItem = {
            id: ctx.assistantItemId,
            type: "assistant_message",
            threadId: ctx.threadId,
            runId: ctx.runId,
            nodeId: ctx.rootNodeId,
            providerThreadId: ctx.providerThreadId,
            providerTurnId: ctx.providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: ctx.assistantItemOrdinal,
            status: streaming ? "running" : "completed",
            title: null,
            messageId: ctx.assistantMessageId,
            text: ctx.assistantText,
            streaming,
            startedAt: ctx.startedAt,
            completedAt: streaming ? null : ts,
            updatedAt: ts,
          };
          emit({ type: "turn_item.updated", driver: MELIS_PROVIDER, turnItem: item });
        };

        const unsubscribe = rpc.subscribeEvents((ev: MelisHarnessEvent) => {
          const nativeId = ev.sessionId ?? "";
          const ctx = activeTurns.get(nativeId);
          if (!ctx) return;
          const ts = DateTime.nowUnsafe();

          switch (ev.kind) {
            case "text.delta": {
              if (!ev.delta) return;
              ctx.assistantText += ev.delta;
              emitAssistantMessage(ctx, ts, true);
              break;
            }
            case "tool.started": {
              const callId = ev.callId ?? `call-${ctx.itemOrdinal + 1}`;
              ctx.itemOrdinal += 1;
              const ordinal = makeNonNegativeInt(ctx.itemOrdinal);
              const itemId = idAllocator.derive.turnItemFromProviderItem({
                driver: MELIS_PROVIDER,
                nativeItemId: `${ctx.providerTurnId}:tool:${callId}`,
              });
              const command = ev.command ?? "";
              ctx.toolItems.set(callId, { itemId, ordinal, startedAt: ts, command });
              const item: OrchestrationV2TurnItem = {
                id: itemId,
                type: "command_execution",
                threadId: ctx.threadId,
                runId: ctx.runId,
                nodeId: ctx.rootNodeId,
                providerThreadId: ctx.providerThreadId,
                providerTurnId: ctx.providerTurnId,
                nativeItemRef: {
                  driver: MELIS_PROVIDER,
                  nativeId: TrimmedNonEmptyString.make(callId),
                  strength: "strong",
                },
                parentItemId: null,
                ordinal,
                status: "running",
                title: command.length > 96 ? `${command.slice(0, 93)}...` : command || "bash",
                input: command,
                startedAt: ts,
                completedAt: null,
                updatedAt: ts,
              };
              emit({ type: "turn_item.updated", driver: MELIS_PROVIDER, turnItem: item });
              break;
            }
            case "tool.finished": {
              const callId = ev.callId ?? "";
              const tracked = ctx.toolItems.get(callId);
              if (!tracked) return;
              const exitCode = ev.exitCode ?? 0;
              const item: OrchestrationV2TurnItem = {
                id: tracked.itemId,
                type: "command_execution",
                threadId: ctx.threadId,
                runId: ctx.runId,
                nodeId: ctx.rootNodeId,
                providerThreadId: ctx.providerThreadId,
                providerTurnId: ctx.providerTurnId,
                nativeItemRef: {
                  driver: MELIS_PROVIDER,
                  nativeId: TrimmedNonEmptyString.make(callId),
                  strength: "strong",
                },
                parentItemId: null,
                ordinal: tracked.ordinal,
                status: exitCode === 0 ? "completed" : "failed",
                title:
                  tracked.command.length > 96
                    ? `${tracked.command.slice(0, 93)}...`
                    : tracked.command || "bash",
                input: tracked.command,
                output: ev.output ?? "",
                exitCode,
                ...(exitCode !== 0 ? { outputIndicatesFailure: true } : {}),
                startedAt: tracked.startedAt,
                completedAt: ts,
                updatedAt: ts,
              };
              emit({ type: "turn_item.updated", driver: MELIS_PROVIDER, turnItem: item });
              break;
            }
            case "artifacts.collected": {
              if (!ev.artifacts || ev.artifacts.length === 0) return;
              ctx.assistantText += formatArtifactsSummary(ev.artifacts);
              emitAssistantMessage(ctx, ts, true);
              break;
            }
            default:
              break;
          }
        });

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            unsubscribe();
            for (const nativeId of nativeSessions.values()) {
              yield* rpc.call("session.destroy", { sessionId: nativeId }, 5_000).pipe(Effect.ignore);
            }
            nativeSessions.clear();
            activeTurns.clear();
            yield* Queue.shutdown(eventQueue);
          }),
        );

        const buildRpcProvidersPayload = () => {
          const providers = readMelisLlmProviders(config);
          const out: Record<
            string,
            {
              readonly name?: string;
              readonly baseUrl: string;
              readonly api: string;
              readonly apiKey?: string;
              readonly headers?: Readonly<Record<string, string>>;
              readonly discoverModels: boolean;
              readonly models: MelisLlmProviderConfig["models"];
            }
          > = {};
          for (const [rawId, prov] of Object.entries(providers)) {
            const id = rawId.trim().toLowerCase();
            if (!id) continue;
            const resolvedKey = resolveMelisProviderApiKey(id, prov, config, processEnv);
            out[id] = {
              ...(prov.name ? { name: prov.name } : {}),
              baseUrl: prov.baseUrl,
              api: prov.api,
              ...(resolvedKey ? { apiKey: resolvedKey } : prov.apiKeyEnv ? { apiKey: prov.apiKeyEnv } : {}),
              ...(prov.headers ? { headers: prov.headers } : {}),
              discoverModels: prov.discoverModels,
              models: prov.models,
            };
          }
          return out;
        };

        const resolveEndpointForModel = (modelSlug: string) => {
          const providers = readMelisLlmProviders(config);
          const effectiveSlug = modelSlug.trim() || config.defaultModel.trim() || "openai/gpt-4.1-mini";
          const { providerId, modelId } = splitMelisModelSlug(effectiveSlug);
          const matchedProviderId =
            (providerId && Object.hasOwn(providers, providerId) ? providerId : undefined) ??
            Object.keys(providers)[0];
          const prov = matchedProviderId ? providers[matchedProviderId] : undefined;
          const declaredModel = prov?.models.find((m) => m.id === modelId);
          return {
            slug: effectiveSlug,
            baseUrl: prov?.baseUrl ?? "",
            apiKey:
              matchedProviderId && prov
                ? resolveMelisProviderApiKey(matchedProviderId, prov, config, processEnv)
                : "",
            extraHeaders: prov?.headers,
            model: prov ? modelId : effectiveSlug,
            contextWindow: declaredModel?.contextWindow ?? 0,
          };
        };

        const ensureMelisSandboxSession = Effect.fn("MelisAdapter.ensureSandboxSession")(
          function* (
            providerThreadId: ProviderThreadId,
            threadId: string,
            cwd: string | null,
            modelSlug: string,
          ) {
            const existing = nativeSessions.get(providerThreadId);
            if (existing) return existing;

            const activeProfile = resolveActiveMelisProfile(config);
            const endpoint = resolveEndpointForModel(modelSlug);
            const artifactDestDir = pathService.join(melisDataDir, "artifacts", threadId);

            const created = yield* rpc.call<{ id: string }>(
              "session.create",
              {
                sessionId: `t-${providerThreadId}`,
                projectDir: cwd ?? "",
                artifactDestDir,
                profile: activeProfile,
                modelsConfigPath: config.modelsConfigPath.trim(),
                providers: buildRpcProvidersPayload(),
                baseUrl: endpoint.baseUrl,
                apiKey: endpoint.apiKey,
                ...(endpoint.extraHeaders ? { extraHeaders: endpoint.extraHeaders } : {}),
                model: endpoint.model,
                ...(endpoint.contextWindow > 0 ? { contextWindow: endpoint.contextWindow } : {}),
              },
              60_000,
            );
            nativeSessions.set(providerThreadId, created.id);
            return created.id;
          },
        );

        const ensureThread: ProviderAdapter.ProviderAdapterSessionRuntime["ensureThread"] =
          Effect.fn("MelisAdapter.ensureThread")(function* (ensureInput) {
            const ts = yield* DateTime.now;
            const nativeThreadKey =
              ensureInput.existingProviderThread?.nativeThreadRef?.nativeId ??
              `melis-${ensureInput.threadId}`;
            const providerThreadId =
              ensureInput.existingProviderThread?.id ??
              idAllocator.derive.providerThread({
                driver: MELIS_PROVIDER,
                providerInstanceId: instanceId,
                nativeThreadId: nativeThreadKey,
              });
            const nativeSessionId = yield* ensureMelisSandboxSession(
              providerThreadId,
              ensureInput.threadId,
              ensureInput.runtimePolicy.cwd,
              ensureInput.modelSelection.model,
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterEnsureThreadError({
                    driver: MELIS_PROVIDER,
                    threadId: ensureInput.threadId,
                    cause,
                  }),
              ),
            );
            return {
              id: providerThreadId,
              driver: MELIS_PROVIDER,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: ensureInput.threadId,
              ownerNodeId: null,
              nativeThreadRef: {
                driver: MELIS_PROVIDER,
                nativeId: TrimmedNonEmptyString.make(nativeSessionId),
                strength: "strong",
              },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: ensureInput.existingProviderThread?.firstRunOrdinal ?? null,
              lastRunOrdinal: ensureInput.existingProviderThread?.lastRunOrdinal ?? null,
              handoffIds: ensureInput.existingProviderThread?.handoffIds ?? [],
              forkedFrom: ensureInput.existingProviderThread?.forkedFrom ?? null,
              pendingBackgroundTasks: [],
              contextUsage: null,
              nativeMetadata: null,
              goal: null,
              createdAt: ensureInput.existingProviderThread?.createdAt ?? ts,
              updatedAt: ts,
            } satisfies OrchestrationV2ProviderThread;
          });

        const resumeThread: ProviderAdapter.ProviderAdapterSessionRuntime["resumeThread"] =
          Effect.fn("MelisAdapter.resumeThread")(function* (resumeInput) {
            const ts = yield* DateTime.now;
            const cwd = resumeInput.runtimePolicy?.cwd ?? input.runtimePolicy.cwd;
            const model = resumeInput.modelSelection?.model ?? config.defaultModel;
            const nativeId = yield* ensureMelisSandboxSession(
              resumeInput.providerThread.id,
              resumeInput.threadId ?? resumeInput.providerThread.appThreadId ?? resumeInput.providerThread.id,
              cwd,
              model,
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterResumeThreadError({
                    driver: MELIS_PROVIDER,
                    providerSessionId: input.providerSessionId,
                    providerThreadId: resumeInput.providerThread.id,
                    cause,
                  }),
              ),
            );
            return {
              ...resumeInput.providerThread,
              providerSessionId: input.providerSessionId,
              nativeThreadRef: {
                driver: MELIS_PROVIDER,
                nativeId: TrimmedNonEmptyString.make(nativeId),
                strength: "strong",
              },
              status: "idle",
              updatedAt: ts,
            };
          });

        const startTurn: ProviderAdapter.ProviderAdapterSessionRuntime["startTurn"] = Effect.fn(
          "MelisAdapter.startTurn",
        )(function* (turnInput) {
          const ts = yield* DateTime.now;
          const nativeId = yield* ensureMelisSandboxSession(
            turnInput.providerThread.id,
            turnInput.threadId,
            turnInput.runtimePolicy.cwd,
            turnInput.modelSelection.model,
          ).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: MELIS_PROVIDER,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  runId: turnInput.runId,
                  cause,
                }),
            ),
          );

          const nativeTurnKey = `${turnInput.runId}:${turnInput.providerTurnOrdinal}`;
          const providerTurnId = idAllocator.derive.providerTurn({
            driver: MELIS_PROVIDER,
            nativeTurnId: nativeTurnKey,
          });
          const assistantMessageId = idAllocator.derive.messageFromProviderItem({
            driver: MELIS_PROVIDER,
            nativeItemId: `${nativeTurnKey}:assistant`,
          });
          const assistantItemId = idAllocator.derive.turnItemFromProviderItem({
            driver: MELIS_PROVIDER,
            nativeItemId: `${nativeTurnKey}:assistant`,
          });
          const runOrdinal = makePositiveInt(turnInput.runOrdinal);

          const ctx: ActiveTurnContext = {
            threadId: turnInput.threadId,
            runId: turnInput.runId,
            runOrdinal,
            attemptId: turnInput.attemptId,
            rootNodeId: turnInput.rootNodeId,
            providerThreadId: turnInput.providerThread.id,
            providerTurnId,
            assistantMessageId,
            assistantItemId,
            assistantItemOrdinal: makeNonNegativeInt(1000),
            startedAt: ts,
            assistantText: "",
            itemOrdinal: 0,
            toolItems: new Map(),
          };
          activeTurns.set(nativeId, ctx);

          emit({
            type: "provider_turn.updated",
            driver: MELIS_PROVIDER,
            threadId: turnInput.threadId,
            providerTurn: {
              id: providerTurnId,
              providerThreadId: turnInput.providerThread.id,
              nodeId: turnInput.rootNodeId,
              runAttemptId: turnInput.attemptId,
              nativeTurnRef: {
                driver: MELIS_PROVIDER,
                nativeId: TrimmedNonEmptyString.make(nativeTurnKey),
                strength: "strong",
              },
              ordinal: makePositiveInt(turnInput.providerTurnOrdinal),
              status: "running",
              startedAt: ts,
              completedAt: null,
            },
          });

          const turnEndpoint = resolveEndpointForModel(turnInput.modelSelection.model);
          const reasoningEffort = getModelSelectionStringOptionValue(
            turnInput.modelSelection,
            "thinking",
          );

          yield* Effect.forkDetach(
            rpc
              .call<{ finalText?: string; aborted?: boolean }>(
                "session.turn",
                {
                  sessionId: nativeId,
                  turnId: providerTurnId,
                  prompt: turnInput.message.text,
                  ...(turnEndpoint.baseUrl ? { baseUrl: turnEndpoint.baseUrl } : {}),
                  ...(turnEndpoint.apiKey ? { apiKey: turnEndpoint.apiKey } : {}),
                  ...(turnEndpoint.extraHeaders ? { extraHeaders: turnEndpoint.extraHeaders } : {}),
                  model: turnEndpoint.model,
                  ...(turnEndpoint.contextWindow > 0
                    ? { contextWindow: turnEndpoint.contextWindow }
                    : {}),
                  ...(reasoningEffort ? { reasoningEffort } : {}),
                },
                0,
              )
              .pipe(
                Effect.match({
                  onSuccess: (res) => {
                    const doneTs = DateTime.nowUnsafe();
                    const finalText = ctx.assistantText || res?.finalText || "";
                    if (finalText) {
                      ctx.assistantText = finalText;
                      emitAssistantMessage(ctx, doneTs, false);
                    }
                    activeTurns.delete(nativeId);
                    emit({
                      type: "turn.terminal",
                      driver: MELIS_PROVIDER,
                      providerThreadId: ctx.providerThreadId,
                      providerTurnId: ctx.providerTurnId,
                      runOrdinal: ctx.runOrdinal,
                      status: res?.aborted ? "interrupted" : "completed",
                      failure: null,
                      threadDisposition: "reusable",
                    });
                  },
                  onFailure: (err) => {
                    activeTurns.delete(nativeId);
                    emit({
                      type: "turn.terminal",
                      driver: MELIS_PROVIDER,
                      providerThreadId: ctx.providerThreadId,
                      providerTurnId: ctx.providerTurnId,
                      runOrdinal: ctx.runOrdinal,
                      failureItemOrdinal: makePositiveInt(ctx.itemOrdinal + 1),
                      status: "failed",
                      failure: makeProviderFailure({
                        message: err.message,
                        class: "provider_error",
                      }),
                      threadDisposition: "reusable",
                    });
                  },
                }),
              ),
          );
        });

        const steerTurn: ProviderAdapter.ProviderAdapterSessionRuntime["steerTurn"] = Effect.fn(
          "MelisAdapter.steerTurn",
        )(function* (steerInput) {
          const nativeId = nativeSessions.get(steerInput.providerThread.id);
          if (!nativeId) {
            return yield* new ProviderAdapter.ProviderAdapterSessionStoppedError({
              driver: MELIS_PROVIDER,
            });
          }
          yield* rpc
            .call("session.steer", {
              sessionId: nativeId,
              message: steerInput.message.text,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterSteerRunError({
                    driver: MELIS_PROVIDER,
                    providerThreadId: steerInput.providerThread.id,
                    providerTurnId: steerInput.providerTurnId,
                    cause,
                  }),
              ),
            );
          emit({
            type: "steer.updated",
            driver: MELIS_PROVIDER,
            threadId: steerInput.threadId,
            runId: steerInput.runId,
            messageId: steerInput.message.messageId,
            status: "completed",
          });
        });

        const interruptTurn: ProviderAdapter.ProviderAdapterSessionRuntime["interruptTurn"] =
          Effect.fn("MelisAdapter.interruptTurn")(function* (interruptInput) {
            const nativeId = nativeSessions.get(interruptInput.providerThread.id);
            if (!nativeId) return;
            yield* rpc
              .call("session.interrupt", { sessionId: nativeId }, 10_000)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterInterruptError({
                      driver: MELIS_PROVIDER,
                      providerThreadId: interruptInput.providerThread.id,
                      providerTurnId: interruptInput.providerTurnId,
                      cause,
                    }),
                ),
              );
          });

        const respondToRuntimeRequest: ProviderAdapter.ProviderAdapterSessionRuntime["respondToRuntimeRequest"] =
          () => Effect.void;

        const readThreadSnapshot: ProviderAdapter.ProviderAdapterSessionRuntime["readThreadSnapshot"] =
          (readInput) =>
            Effect.succeed({
              providerThread: readInput.providerThread,
              messages: [],
              runtimeRequests: [],
            });

        const rollbackThread: ProviderAdapter.ProviderAdapterSessionRuntime["rollbackThread"] = (
          rollbackInput,
        ) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterRollbackThreadError({
              driver: MELIS_PROVIDER,
              providerThreadId: rollbackInput.providerThread.id,
              cause: new Error("Melis does not support native thread rollback."),
            }),
          );

        const forkThread: ProviderAdapter.ProviderAdapterSessionRuntime["forkThread"] = (
          forkInput,
        ) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterForkThreadError({
              driver: MELIS_PROVIDER,
              providerThreadId: forkInput.sourceProviderThread.id,
              cause: new Error("Melis does not support native thread forking."),
            }),
          );

        return {
          instanceId,
          driver: MELIS_PROVIDER,
          providerSessionId: input.providerSessionId,
          providerSession,
          canResumeAfterRestart: false,
          backgroundTasksEndWithProcess: true,
          events: Stream.fromQueue(eventQueue),
          ensureThread,
          resumeThread,
          startTurn,
          steerTurn,
          interruptTurn,
          respondToRuntimeRequest,
          readThreadSnapshot,
          rollbackThread,
          forkThread,
        } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
      }),
    });
  }),
};
