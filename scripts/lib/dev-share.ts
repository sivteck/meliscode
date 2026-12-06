import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class TailscaleUnavailableError extends Schema.TaggedError<TailscaleUnavailableError>()(
  "TailscaleUnavailableError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Tailscale sharing is not supported in MelisCode.";
  }

  get hint(): string {
    return "Bind a LAN or WireGuard address instead.";
  }
}

export type DevShareError = TailscaleUnavailableError;

export const unshareDevServer = (
  _webPort: number,
): Effect.Effect<{
  readonly cleared: boolean;
  readonly explanation?: string | undefined;
}> => Effect.succeed({ cleared: true });

export interface DevShareResult {
  readonly url: string;
  readonly host: string;
}

export const shareDevServer = Effect.fn("devShare.shareDevServer")(function* (_input: {
  readonly webPort: number;
  readonly localTarget?: { readonly port: number; readonly host: string };
}): Effect.fn.Return<DevShareResult, DevShareError> {
  return yield* new TailscaleUnavailableError({ cause: "removed" });
});
