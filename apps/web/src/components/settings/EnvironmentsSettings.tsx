import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, RefreshCwIcon, ServerIcon, Trash2Icon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { connectPairing } from "~/connection/onboarding";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

function phaseBadgeVariant(phase: string): "success" | "warning" | "error" | "secondary" {
  if (phase === "connected") return "success";
  if (phase === "connecting" || phase === "reconnecting") return "warning";
  if (phase === "error" || phase === "auth-failed") return "error";
  return "secondary";
}

export function EnvironmentsSettings() {
  const gt = useGT();
  const messages = useMessages();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const pairEnvironment = useAtomCommand(connectPairing, { reportFailure: false });
  const retryEnvironment = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const removeEnvironment = useAtomCommand(environmentCatalog.remove, { reportFailure: false });

  const [pairingInput, setPairingInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleAddServer = async (event: FormEvent) => {
    event.preventDefault();
    const raw = pairingInput.trim();
    if (!raw || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    const label = labelInput.trim();
    const result = await pairEnvironment({
      pairingUrl: raw,
      ...(label.length > 0 ? { label } : {}),
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const err = squashAtomCommandFailure(result);
        setErrorMessage(thrownErrorMessage(err, messages) ?? gt`Could not connect to server.`);
      }
      return;
    }
    setPairingInput("");
    setLabelInput("");
    toastManager.add({
      type: "success",
      title: gt`Environment added`,
      description: gt`Connected and saved for future sessions.`,
    });
  };

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="environments-list"
        title={gt`Environments`}
        description={gt`Local and remote MelisCode servers connected over LAN or WireGuard.`}
      >
        {environments.length === 0 ? (
          <SettingsRow
            title={gt`No environments connected`}
            description={gt`Add a remote MelisCode server below using its pairing URL.`}
          />
        ) : (
          environments.map((env) => {
            const isPrimary = env.environmentId === primaryEnvironmentId;
            return (
              <SettingsRow
                key={env.environmentId}
                title={
                  <span className="inline-flex items-center gap-2">
                    <ServerIcon className="size-3.5 text-muted-foreground" />
                    <span>{env.label}</span>
                    {isPrimary ? (
                      <Badge variant="secondary" size="sm">
                        <T>Local</T>
                      </Badge>
                    ) : null}
                    <Badge variant={phaseBadgeVariant(env.connection.phase)} size="sm">
                      {env.connection.phase}
                    </Badge>
                  </span>
                }
                description={env.displayUrl ?? env.environmentId}
                control={
                  <div className="flex items-center gap-1.5">
                    {env.connection.phase !== "connected" ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void retryEnvironment(env.environmentId)}
                      >
                        <RefreshCwIcon className="size-3" />
                        <T>Reconnect</T>
                      </Button>
                    ) : null}
                    {!isPrimary ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={gt`Remove environment`}
                        onClick={() => void removeEnvironment(env.environmentId)}
                      >
                        <Trash2Icon className="size-3.5 text-muted-foreground" />
                      </Button>
                    ) : null}
                  </div>
                }
              />
            );
          })
        )}
      </SettingsSection>

      <SettingsSection
        id="environments-add"
        title={gt`Add Remote Server`}
        description={gt`Run MelisCode on a Debian, Ubuntu, Arch, or Alpine host over LAN or WireGuard, then paste its pairing URL here.`}
      >
        <form onSubmit={(event) => void handleAddServer(event)} className="flex flex-col gap-3 p-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="meliscode-pairing-url" className="text-xs font-medium text-foreground">
              <T>Pairing URL</T>
            </label>
            <Input
              id="meliscode-pairing-url"
              type="text"
              placeholder="http://10.0.0.2:3773/pair#token=..."
              value={pairingInput}
              onChange={(event) => setPairingInput(event.currentTarget.value)}
              disabled={submitting}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="meliscode-env-label" className="text-xs font-medium text-foreground">
              <T>Label (optional)</T>
            </label>
            <Input
              id="meliscode-env-label"
              type="text"
              placeholder={gt`e.g. Linux Build Box`}
              value={labelInput}
              onChange={(event) => setLabelInput(event.currentTarget.value)}
              disabled={submitting}
            />
          </div>
          {errorMessage ? (
            <p role="alert" className="text-xs text-destructive">
              {errorMessage}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={submitting || !pairingInput.trim()}>
              <PlusIcon className="size-3.5" />
              {submitting ? <T>Connecting…</T> : <T>Connect server</T>}
            </Button>
          </div>
        </form>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
