// Helpers for composing email drafts (mailto: and RFC 5322 .eml with attachment) from a Git patch.

const MAX_MAILTO_URL_LENGTH = 16_000;

export interface PatchEmailMetadata {
  readonly repoName?: string | undefined;
  readonly branch?: string | undefined;
  readonly commitSubject?: string | undefined;
  readonly fileCount?: number | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
}

export function buildPatchFilename(rawName?: string): string {
  const sanitized = (rawName || "meliscode-changes")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  return `${sanitized || "changes"}.patch`;
}

export function buildDefaultPatchSubject(meta: PatchEmailMetadata): string {
  const commit = meta.commitSubject?.trim();
  if (commit) return `[PATCH] ${commit}`;
  const repo = meta.repoName?.trim();
  const branch = meta.branch?.trim();
  if (repo && branch) return `[PATCH] ${repo} (${branch})`;
  if (repo) return `[PATCH] ${repo}`;
  if (branch) return `[PATCH] ${branch}`;
  return "[PATCH]";
}

function formatStatsLine(meta: PatchEmailMetadata): string {
  const parts: string[] = [];
  if (meta.fileCount !== undefined && meta.fileCount > 0) {
    parts.push(`${meta.fileCount} ${meta.fileCount === 1 ? "file" : "files"} changed`);
  }
  if (meta.additions !== undefined || meta.deletions !== undefined) {
    parts.push(`+${meta.additions ?? 0} / -${meta.deletions ?? 0}`);
  }
  return parts.join(" · ");
}

export function buildPatchEmailBody(input: {
  readonly note: string;
  readonly patch: string;
  readonly filename: string;
  readonly inlinePatch: boolean;
  readonly meta?: PatchEmailMetadata | undefined;
}): string {
  const sections: string[] = [];
  const trimmedNote = input.note.trim();
  if (trimmedNote) sections.push(trimmedNote);

  const stats = input.meta ? formatStatsLine(input.meta) : "";
  const summaryLines = [
    stats ? `Summary: ${stats}` : "",
    `Apply with: git apply ${input.filename}`,
  ].filter(Boolean);
  sections.push(summaryLines.join("\n"));

  if (input.inlinePatch) {
    const normalizedPatch = input.patch.endsWith("\n") ? input.patch : `${input.patch}\n`;
    sections.push(`---\n\n${normalizedPatch}`);
  } else {
    sections.push(`(Patch attached / saved as ${input.filename})`);
  }

  return sections.join("\n\n");
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").trim();
}

export function buildPatchMailtoUrl(input: {
  readonly to: string;
  readonly cc: string;
  readonly subject: string;
  readonly note: string;
  readonly patch: string;
  readonly filename: string;
  readonly meta?: PatchEmailMetadata | undefined;
}): { readonly url: string; readonly includesInlinePatch: boolean } {
  const to = sanitizeHeaderValue(input.to);
  const cc = sanitizeHeaderValue(input.cc);
  const subject = sanitizeHeaderValue(input.subject);

  const encodeMailto = (body: string) => {
    const params: string[] = [];
    if (cc) params.push(`cc=${encodeURIComponent(cc)}`);
    if (subject) params.push(`subject=${encodeURIComponent(subject)}`);
    if (body) params.push(`body=${encodeURIComponent(body)}`);
    const query = params.length > 0 ? `?${params.join("&")}` : "";
    return `mailto:${encodeURIComponent(to).replace(/%2C/gi, ",").replace(/%40/gi, "@")}${query}`;
  };

  const inlineBody = buildPatchEmailBody({
    note: input.note,
    patch: input.patch,
    filename: input.filename,
    inlinePatch: true,
    meta: input.meta,
  });
  const inlineUrl = encodeMailto(inlineBody);
  if (inlineUrl.length <= MAX_MAILTO_URL_LENGTH) {
    return { url: inlineUrl, includesInlinePatch: true };
  }

  const summaryBody = buildPatchEmailBody({
    note: input.note,
    patch: input.patch,
    filename: input.filename,
    inlinePatch: false,
    meta: input.meta,
  });
  return { url: encodeMailto(summaryBody), includesInlinePatch: false };
}

function toBase64Lines(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const b64 = btoa(binary);
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join("\r\n");
}

export function buildPatchEmlContent(input: {
  readonly to: string;
  readonly cc: string;
  readonly subject: string;
  readonly note: string;
  readonly patch: string;
  readonly filename: string;
  readonly meta?: PatchEmailMetadata | undefined;
}): string {
  const boundary = `----meliscode-patch-${Date.now().toString(36)}`;
  const normalizedPatch = input.patch.endsWith("\n") ? input.patch : `${input.patch}\n`;
  const body = buildPatchEmailBody({
    note: input.note,
    patch: normalizedPatch,
    filename: input.filename,
    inlinePatch: false,
    meta: input.meta,
  }).replace(/\r?\n/gu, "\r\n");

  const headers = [
    "X-Unsent: 1",
    input.to.trim() ? `To: ${sanitizeHeaderValue(input.to)}` : "",
    input.cc.trim() ? `Cc: ${sanitizeHeaderValue(input.cc)}` : "",
    `Subject: ${sanitizeHeaderValue(input.subject) || "[PATCH]"}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ].filter(Boolean);

  const safeFilename = input.filename.replace(/["\\\r\n]/gu, "_");
  return [
    ...headers,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    body,
    "",
    `--${boundary}`,
    `Content-Type: text/x-patch; charset="utf-8"; name="${safeFilename}"`,
    `Content-Disposition: attachment; filename="${safeFilename}"`,
    "Content-Transfer-Encoding: base64",
    "",
    toBase64Lines(normalizedPatch),
    "",
    `--${boundary}--`,
    "",
  ].join("\r\n");
}
