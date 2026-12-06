import type { DeviceHostSummary, SshDeviceHostConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DeviceHost from "./DeviceHost.ts";

export class SshWindowsHostError extends Schema.TaggedError<SshWindowsHostError>()(
  "SshWindowsHostError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "SSH device hosts are not supported in MelisCode.";
  }
}
export const isSshWindowsHostError = Schema.is(SshWindowsHostError);

export class SshConnectError extends Schema.TaggedError<SshConnectError>()("SshConnectError", {
  reason: Schema.Literals(["host_key_unknown", "host_key_changed", "auth", "resolve", "connect"]),
  target: Schema.String,
  detail: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "SSH device hosts are not supported in MelisCode.";
  }
}
export const isSshConnectError = Schema.is(SshConnectError);

export const probe = Effect.fn("SshDeviceHost.probe")(function* (
  config: SshDeviceHostConfig,
  _owner?: string,
): Effect.fn.Return<DeviceHostSummary, DeviceHost.DeviceHostError> {
  return yield* new DeviceHost.DeviceHostError({
    hostId: config.id,
    step: "probe",
    cause: new Error("SSH device hosts are not supported in MelisCode."),
  });
});

export const make = Effect.fn("SshDeviceHost.make")(function* (
  config: SshDeviceHostConfig,
  _onReady: (
    ready: DeviceHost.DeviceHostAgentReady,
  ) => Effect.Effect<void, DeviceHost.DeviceHostError> = () => Effect.void,
  _onStatus: (
    status: "starting" | "ready" | "failed",
    detail?: string,
  ) => Effect.Effect<void> = () => Effect.void,
) {
  const unsupported = () =>
    Effect.fail(
      new DeviceHost.DeviceHostError({
        hostId: config.id,
        step: "start",
        cause: new Error("SSH device hosts are not supported in MelisCode."),
      }),
    );
  const summary: DeviceHostSummary = {
    id: config.id,
    label: config.label,
    kind: "ssh",
    hubInstalled: false,
    agentDeviceInstalled: false,
    platforms: [],
  };
  return {
    id: config.id,
    label: config.label,
    summary: Effect.succeed(summary),
    inspect: probe(config),
    current: Effect.succeed(null),
    ensureReady: Effect.fn("SshDeviceHost.ensureReady")(function* () {
      return yield* unsupported();
    }),
    ensureAgentReady: Effect.fn("SshDeviceHost.ensureAgentReady")(function* () {
      return yield* unsupported();
    }),
    stopAgent: Effect.void,
    stop: Effect.void,
    platformAvailability: Effect.fn("SshDeviceHost.platformAvailability")(function* (platform) {
      return {
        platform,
        available: false,
        reason: "SSH device hosts are not supported in MelisCode.",
      };
    }),
  } satisfies DeviceHost.DeviceHost["Service"];
});
