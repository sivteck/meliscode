import type {
  DesktopDiscoveredSshHost,
  DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentTarget,
  DesktopSshEnvironmentEnsureOptions,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

export class SshUnsupportedError extends Schema.TaggedError<SshUnsupportedError>()(
  "SshUnsupportedError",
  { message: Schema.String },
) {}

export type DesktopSshEnvironmentOperationError = SshUnsupportedError;
export type DesktopSshEnvironmentDiscoverError = SshUnsupportedError;

export class DesktopSshEnvironment extends Context.Service<
  DesktopSshEnvironment,
  {
    readonly discoverHosts: (input?: {
      readonly homeDir?: string;
    }) => Effect.Effect<readonly DesktopDiscoveredSshHost[], DesktopSshEnvironmentDiscoverError>;
    readonly resolveHost: (
      alias: string,
    ) => Effect.Effect<DesktopSshEnvironmentTarget, DesktopSshEnvironmentOperationError>;
    readonly ensureEnvironment: (
      target: DesktopSshEnvironmentTarget,
      options?: DesktopSshEnvironmentEnsureOptions,
    ) => Effect.Effect<DesktopSshEnvironmentBootstrap, DesktopSshEnvironmentOperationError>;
    readonly finishTunnelClaim: (claim: string, retain: boolean) => Effect.Effect<void>;
    readonly disconnectEnvironment: (
      target: DesktopSshEnvironmentTarget,
    ) => Effect.Effect<void, DesktopSshEnvironmentOperationError>;
    readonly closeAllTunnels: Effect.Effect<void>;
  }
>()("@t3tools/desktop/ssh/DesktopSshEnvironment") {}

export interface DesktopSshEnvironmentLayerOptions {
  readonly resolveCliRunner?: Effect.Effect<unknown>;
  readonly resolveLauncherId?: Effect.Effect<string | null>;
}

export const resolveDesktopSshCliRunner = (
  _environment: DesktopEnvironment.DesktopEnvironment["Service"],
  _env: NodeJS.ProcessEnv,
): Record<string, never> => ({});

export const readOrCreateLauncherId = Effect.fn("desktop.ssh.readOrCreateLauncherId")(function* (
  _filePath: string,
) {
  return null as string | null;
});

export function isDesktopSshPasswordPromptCancellation(
  _error: unknown,
): _error is { readonly message: string } {
  return false;
}

const unsupported = () =>
  Effect.fail(
    new SshUnsupportedError({ message: "SSH remote environments are not supported in MelisCode." }),
  );

export const make = Effect.succeed(
  DesktopSshEnvironment.of({
    discoverHosts: Effect.fn("DesktopSshEnvironment.discoverHosts")(function* () {
      return [];
    }),
    resolveHost: Effect.fn("DesktopSshEnvironment.resolveHost")(function* () {
      return yield* unsupported();
    }),
    ensureEnvironment: Effect.fn("DesktopSshEnvironment.ensureEnvironment")(function* () {
      return yield* unsupported();
    }),
    finishTunnelClaim: Effect.fn("DesktopSshEnvironment.finishTunnelClaim")(function* () {}),
    disconnectEnvironment: Effect.fn("DesktopSshEnvironment.disconnectEnvironment")(
      function* () {},
    ),
    closeAllTunnels: Effect.void,
  }),
);

export const layer = (_options: DesktopSshEnvironmentLayerOptions = {}) =>
  Layer.effect(DesktopSshEnvironment, make);
