import { describe, expect, it } from "vite-plus/test";
import {
  buildDefaultPatchSubject,
  buildPatchEmlContent,
  buildPatchFilename,
  buildPatchMailtoUrl,
} from "./patchEmail";

describe("patchEmail", () => {
  it("builds sanitized patch filenames and [PATCH] subjects", () => {
    expect(buildPatchFilename("My Cool Repo!")).toBe("my-cool-repo.patch");
    expect(buildDefaultPatchSubject({ repoName: "meliscode", branch: "main" })).toBe(
      "[PATCH] meliscode (main)",
    );
    expect(buildDefaultPatchSubject({ commitSubject: "fix(ws): compact deltas" })).toBe(
      "[PATCH] fix(ws): compact deltas",
    );
  });

  it("inlines small patches in mailto: URLs and falls back to summary for huge patches", () => {
    const small = buildPatchMailtoUrl({
      to: "dev@example.com",
      cc: "list@example.com",
      subject: "[PATCH] small fix",
      note: "Please review.",
      patch: "diff --git a/a.ts b/a.ts\n+hello\n",
      filename: "meliscode.patch",
      meta: { fileCount: 1, additions: 1, deletions: 0 },
    });
    expect(small.includesInlinePatch).toBe(true);
    expect(small.url.startsWith("mailto:dev@example.com?")).toBe(true);
    expect(decodeURIComponent(small.url)).toContain("diff --git a/a.ts b/a.ts");

    const huge = buildPatchMailtoUrl({
      to: "dev@example.com",
      cc: "",
      subject: "[PATCH] big change",
      note: "Huge diff",
      patch: `+${"x".repeat(25_000)}\n`,
      filename: "meliscode.patch",
    });
    expect(huge.includesInlinePatch).toBe(false);
    expect(decodeURIComponent(huge.url)).toContain("meliscode.patch");
  });

  it("generates an RFC 5322 .eml draft with X-Unsent and base64 .patch attachment", () => {
    const eml = buildPatchEmlContent({
      to: "dev@example.com",
      cc: "cc@example.com",
      subject: "[PATCH] test",
      note: "Attached patch",
      patch: "diff --git a/foo.txt b/foo.txt\n+bar\n",
      filename: "foo.patch",
      meta: { fileCount: 1, additions: 1, deletions: 0 },
    });
    expect(eml).toContain("X-Unsent: 1");
    expect(eml).toContain("To: dev@example.com");
    expect(eml).toContain("Cc: cc@example.com");
    expect(eml).toContain('Content-Disposition: attachment; filename="foo.patch"');
    expect(eml).toContain("Attached patch");
  });
});
