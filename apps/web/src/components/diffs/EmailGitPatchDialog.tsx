import { useState } from "react";
import { CheckIcon, CopyIcon, DownloadIcon, MailIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  buildDefaultPatchSubject,
  buildPatchEmailBody,
  buildPatchEmlContent,
  buildPatchFilename,
  buildPatchMailtoUrl,
  type PatchEmailMetadata,
} from "../../lib/patchEmail";

export interface EmailGitPatchDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly patch: string;
  readonly meta: PatchEmailMetadata;
}

export function EmailGitPatchDialog({ open, onOpenChange, patch, meta }: EmailGitPatchDialogProps) {
  const gt = useGT();
  const filename = buildPatchFilename(meta.repoName);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState(() => buildDefaultPatchSubject(meta));
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);

  const mailto = buildPatchMailtoUrl({ to, cc, subject, note, patch, filename, meta });
  const patchKb = (new TextEncoder().encode(patch).byteLength / 1024).toFixed(1);

  const openMailClient = () => {
    const anchor = document.createElement("a");
    anchor.href = mailto.url;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  };

  const downloadEmlDraft = () => {
    const eml = buildPatchEmlContent({ to, cc, subject, note, patch, filename, meta });
    const blob = new Blob([eml], { type: "message/rfc822;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename.replace(/\.patch$/u, ".eml");
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const copyFullEmail = () => {
    const body = buildPatchEmailBody({ note, patch, filename, inlinePatch: true, meta });
    const text = `Subject: ${subject}\n\n${body}`;
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      },
      () => undefined,
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Email Git Patch</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Compose an email with this patch inline or download an editable .eml draft with{" "}
              <Var>{filename}</Var> (<Var>{patchKb}</Var> KB) attached.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>To</T>
                </span>
                <Input
                  value={to}
                  onChange={(event) => setTo(event.target.value)}
                  placeholder={gt`reviewer@example.com`}
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>Cc</T>
                </span>
                <Input
                  value={cc}
                  onChange={(event) => setCc(event.target.value)}
                  placeholder={gt`team@example.com`}
                />
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Subject</T>
              </span>
              <Input
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                placeholder={gt`[PATCH] Short summary`}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Note (optional)</T>
              </span>
              <Textarea
                rows={3}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder={gt`Explain what changed and how to test it...`}
              />
            </label>
            {!mailto.includesInlinePatch ? (
              <p className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                <T>
                  This patch is too large for a mailto: link. Use Download .eml Draft to open your
                  mail client with the .patch file attached automatically.
                </T>
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={copyFullEmail}>
            {copied ? (
              <CheckIcon className="size-3.5 text-success" />
            ) : (
              <CopyIcon className="size-3.5" />
            )}
            {copied ? <T>Copied</T> : <T>Copy Email</T>}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={downloadEmlDraft}>
            <DownloadIcon className="size-3.5" />
            <T>Download .eml Draft</T>
          </Button>
          <Button type="button" size="sm" onClick={openMailClient}>
            <MailIcon className="size-3.5" />
            <T>Open in Mail App</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
