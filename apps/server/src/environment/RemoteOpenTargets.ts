import { type RemoteOpenTarget } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class RemoteOpenTargets extends Context.Service<
  RemoteOpenTargets,
  {
    readonly resolveTargets: () => Effect.Effect<ReadonlyArray<RemoteOpenTarget>>;
    readonly resolveSettledTargets: () => Effect.Effect<ReadonlyArray<RemoteOpenTarget>>;
  }
>()("t3/environment/RemoteOpenTargets") {}

const EMPTY_TARGETS: ReadonlyArray<RemoteOpenTarget> = [];

/** @public */
export const make = Effect.succeed(
  RemoteOpenTargets.of({
    resolveTargets: Effect.fn("RemoteOpenTargets.resolveTargets")(function* () {
      return EMPTY_TARGETS;
    }),
    resolveSettledTargets: Effect.fn("RemoteOpenTargets.resolveSettledTargets")(function* () {
      return EMPTY_TARGETS;
    }),
  }),
);

export const layer = Layer.effect(RemoteOpenTargets, make);
