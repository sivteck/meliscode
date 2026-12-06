import type { DeviceHostConfig, SshDeviceHostConfig } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const LocalDeviceHostAddresses = Context.Reference<ReadonlySet<string>>(
  "LocalDeviceHostAddresses",
  {
    defaultValue: () => new Set<string>(),
  },
);

export const isLocalSshDeviceHost = Effect.fn("isLocalSshDeviceHost")(function* (
  _host: SshDeviceHostConfig,
) {
  return false;
});

export const remoteSshDeviceHosts = Effect.fn("remoteSshDeviceHosts")(
  <Host extends DeviceHostConfig>(hosts: ReadonlyArray<Host>) =>
    Effect.succeed(hosts.filter((host) => host.kind !== "ssh")),
);
