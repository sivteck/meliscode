import { msg } from "gt-i18n";
import { type MarkedText, markedTextEnglish } from "../errors/translatable.ts";
import type {
  AuthMcpApprovalDecisionRequest,
  AuthMcpApprovalDetails,
  AuthMcpAuthorizationRequest,
  EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";

import type * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import { createRuntimeCommand } from "./runtime.ts";

export class ConnectMcpApprovalUnavailableError extends Schema.TaggedError<ConnectMcpApprovalUnavailableError>()(
  "ConnectMcpApprovalUnavailableError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("MCP OAuth approval is not supported in MelisCode.")];
  }
}

export type ConnectMcpApprovalAnswer =
  | { readonly kind: "details"; readonly details: AuthMcpApprovalDetails }
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "refused"; readonly message: string };

export type ConnectMcpApprovalCall =
  | { readonly kind: "approval"; readonly payload: AuthMcpAuthorizationRequest }
  | { readonly kind: "decision"; readonly payload: AuthMcpApprovalDecisionRequest };

const callConnectMcpApproval = Effect.fn("clientRuntime.state.connectMcpApproval")(function* (
  _input: {
    readonly environmentId: EnvironmentId;
    readonly call: ConnectMcpApprovalCall;
  },
): Effect.fn.Return<
  {
    readonly answer: ConnectMcpApprovalAnswer;
    readonly environmentUrl: string;
    readonly environmentLabel: string;
  },
  ConnectMcpApprovalUnavailableError
> {
  return yield* new ConnectMcpApprovalUnavailableError({ cause: "removed" });
});

export function createConnectMcpApprovalCommand<R, E>(
  runtime: Atom.AtomRuntime<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization | HttpClient.HttpClient | R,
    E
  >,
) {
  return createRuntimeCommand(runtime, {
    label: "connectMcpApproval",
    execute: callConnectMcpApproval,
  });
}
