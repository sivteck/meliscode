// @effect-diagnostics nodeBuiltinImport:off - readdir with file types avoids an lstat per child
import * as NodeFSP from "node:fs/promises";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as LayerMap from "effect/LayerMap";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type {
  ProjectEntry,
  ProjectEntryKind,
  ProjectListEntriesResult,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isProjectFaviconPath } from "@t3tools/shared/projectFavicon";
import { scoreSubsequenceMatch } from "@t3tools/shared/searchRanking";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import { type IgnoreFile, parseIgnoreFile } from "./IgnorePatterns.ts";

const WORKSPACE_INDEX_MAX_ENTRIES = 25_000;
const CACHE_TTL_MS = 5_000;
export const WORKSPACE_INDEX_IDLE_TTL = "15 minutes";
const CONTENT_SEARCH_TIME_BUDGET_MS = 500;
const CONTENT_SEARCH_MAX_FILE_BYTES = 1024 * 1024;
const CONTENT_SEARCH_MAX_MATCHES_PER_FILE = 100;
const CONTENT_LINE_MAX_LENGTH = 512;
const DEFAULT_IGNORED_DIRS = new Set([".git", "node_modules", ".next", ".nuxt", ".turbo"]);

export class WorkspaceSearchIndexCreateFailed extends Schema.TaggedError<WorkspaceSearchIndexCreateFailed>()(
  "WorkspaceSearchIndexCreateFailed",
  {
    cwd: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to create the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexScanTimedOut extends Schema.TaggedError<WorkspaceSearchIndexScanTimedOut>()(
  "WorkspaceSearchIndexScanTimedOut",
  {
    cwd: Schema.String,
    timeout: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace search index for '${this.cwd}' did not finish scanning within ${this.timeout}`;
  }
}

export class WorkspaceSearchIndexSearchFailed extends Schema.TaggedError<WorkspaceSearchIndexSearchFailed>()(
  "WorkspaceSearchIndexSearchFailed",
  {
    cwd: Schema.String,
    queryLength: Schema.Number,
    pageSize: Schema.Number,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Workspace search failed for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexRefreshFailed extends Schema.TaggedError<WorkspaceSearchIndexRefreshFailed>()(
  "WorkspaceSearchIndexRefreshFailed",
  {
    cwd: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to refresh the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexDestroyFailed extends Schema.TaggedError<WorkspaceSearchIndexDestroyFailed>()(
  "WorkspaceSearchIndexDestroyFailed",
  {
    cwd: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to destroy the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndex extends Context.Service<
  WorkspaceSearchIndex,
  {
    readonly list: () => Effect.Effect<ProjectListEntriesResult, WorkspaceSearchIndexSearchFailed>;
    readonly search: (
      query: string,
      limit: number,
      kind?: ProjectEntryKind,
      imageOnly?: boolean,
    ) => Effect.Effect<ProjectSearchEntriesResult, WorkspaceSearchIndexSearchFailed>;
    readonly searchContents: (
      input: Omit<ProjectSearchContentsInput, "cwd">,
    ) => Effect.Effect<
      ProjectSearchContentsResult,
      WorkspaceSearchIndexScanTimedOut | WorkspaceSearchIndexSearchFailed
    >;
    readonly refresh: (mode?: "passive") => Effect.Effect<void, WorkspaceSearchIndexRefreshFailed>;
  }
>()("t3/workspace/WorkspaceSearchIndex") {}

function toPosixPath(input: string, hostIsWindows: boolean): string {
  return hostIsWindows ? input.replaceAll("\\", "/") : input;
}

function parentPathOf(input: string): string | undefined {
  const separatorIndex = input.lastIndexOf("/");
  return separatorIndex === -1 ? undefined : input.slice(0, separatorIndex);
}

function withDirectoryAncestors(entries: ReadonlyArray<ProjectEntry>): ProjectEntry[] {
  const entryByPath = new Map(entries.map((entry) => [entry.path, entry]));
  for (const entry of entries) {
    let parentPath = parentPathOf(entry.path);
    while (parentPath) {
      if (!entryByPath.has(parentPath)) {
        entryByPath.set(parentPath, { path: parentPath, kind: "directory" });
      }
      parentPath = parentPathOf(parentPath);
    }
  }
  return [...entryByPath.values()];
}

function escapeRegExp(input: string): string {
  return input.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

function globToRegExp(glob: string): RegExp | null {
  if (!glob.includes("*") && !glob.includes("?") && !glob.includes("{")) return null;
  let regex = "";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i]!;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        regex += ".*";
        i += 2;
        if (glob[i] === "/") i += 1;
      } else {
        regex += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      regex += "[^/]";
      i += 1;
    } else if (ch === "{") {
      let depth = 1;
      let j = i + 1;
      const parts: string[] = [];
      let current = "";
      while (j < glob.length && depth > 0) {
        const c = glob[j]!;
        if (c === "{") {
          depth += 1;
          current += c;
        } else if (c === "}") {
          depth -= 1;
          if (depth === 0) parts.push(current);
          else current += c;
        } else if (c === "," && depth === 1) {
          parts.push(current);
          current = "";
        } else {
          current += c;
        }
        j += 1;
      }
      if (depth === 0) {
        regex += `(?:${parts.map(escapeRegExp).join("|")})`;
        i = j;
      } else {
        regex += "\\{";
        i += 1;
      }
    } else {
      regex += escapeRegExp(ch);
      i += 1;
    }
  }
  try {
    return new RegExp(`(?:^|/)${regex}$`, "i");
  } catch {
    return null;
  }
}

function compileSearchPattern(
  query: string,
  caseSensitive: boolean,
  useRegex: boolean,
): { readonly pattern: RegExp; readonly regexFallbackError?: string } {
  const flags = caseSensitive ? "gu" : "giu";
  if (!useRegex) {
    return { pattern: new RegExp(escapeRegExp(query), flags) };
  }
  try {
    return { pattern: new RegExp(query, flags) };
  } catch (error) {
    return {
      pattern: new RegExp(escapeRegExp(query), flags),
      regexFallbackError: error instanceof Error ? error.message : String(error),
    };
  }
}

const WORD_CHARACTER = /[\p{Letter}\p{Mark}\p{Number}_]/u;

function codePointAt(line: string, index: number): string | undefined {
  const codePoint = line.codePointAt(index);
  return codePoint === undefined ? undefined : String.fromCodePoint(codePoint);
}

function codePointBefore(line: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  const previousCodeUnit = line.charCodeAt(index - 1);
  const previousIndex =
    previousCodeUnit >= 0xdc00 && previousCodeUnit <= 0xdfff ? index - 2 : index - 1;
  return codePointAt(line, previousIndex);
}

function isWholeWordRange(
  line: string,
  range: { readonly start: number; readonly end: number },
): boolean {
  if (range.end <= range.start) return false;
  const isWord = (character: string | undefined) =>
    character !== undefined && WORD_CHARACTER.test(character);
  const leftIsBoundary =
    range.start === 0 ||
    !isWord(codePointBefore(line, range.start)) ||
    !isWord(codePointAt(line, range.start));
  const rightIsBoundary =
    range.end >= line.length ||
    !isWord(codePointAt(line, range.end)) ||
    !isWord(codePointBefore(line, range.end));
  return leftIsBoundary && rightIsBoundary;
}

async function walkWorkspaceEntries(
  cwd: string,
  pathService: Path.Path,
): Promise<{ readonly entries: ProjectEntry[]; readonly truncated: boolean }> {
  const entries: ProjectEntry[] = [];
  let truncated = false;
  let realRoot = cwd;
  try {
    realRoot = await NodeFSP.realpath(cwd);
  } catch {
    // Keep cwd if realpath fails.
  }

  interface StackItem {
    readonly dir: string;
    readonly rel: string;
    readonly ignores: ReadonlyArray<{ readonly dir: string; readonly file: IgnoreFile }>;
  }

  const stack: StackItem[] = [{ dir: cwd, rel: "", ignores: [] }];

  while (stack.length > 0) {
    const current = stack.pop()!;
    let children;
    try {
      children = await NodeFSP.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    let ignores = current.ignores;
    for (const ignoreName of [".gitignore", ".ignore"]) {
      if (children.some((c) => c.name === ignoreName && c.isFile())) {
        try {
          const content = await NodeFSP.readFile(pathService.join(current.dir, ignoreName), "utf8");
          ignores = [{ dir: current.rel, file: parseIgnoreFile(content) }, ...ignores];
        } catch {
          // Ignore unreadable ignore files.
        }
      }
    }

    const isIgnored = (relPath: string, isDirectory: boolean): boolean => {
      for (const { dir, file } of ignores) {
        const relative = dir ? relPath.slice(dir.length + 1) : relPath;
        const decision = file.decide(relative, isDirectory);
        if (decision === "ignored") return true;
        if (decision === "included") return false;
      }
      return false;
    };

    for (const child of children) {
      if (child.name === ".git") continue;
      const relPath = current.rel ? `${current.rel}/${child.name}` : child.name;
      if (child.isSymbolicLink()) {
        if (isIgnored(relPath, false)) continue;
        const absolutePath = pathService.join(current.dir, child.name);
        try {
          const [resolvedTarget, targetStat] = await Promise.all([
            NodeFSP.realpath(absolutePath),
            NodeFSP.stat(absolutePath),
          ]);
          const relative = pathService.relative(realRoot, resolvedTarget);
          if (
            relative === ".." ||
            relative.startsWith(`..${pathService.sep}`) ||
            pathService.isAbsolute(relative) ||
            relative.split(pathService.sep).includes(".git")
          ) {
            continue;
          }
          if (targetStat.isDirectory() || targetStat.isFile()) {
            if (entries.length >= WORKSPACE_INDEX_MAX_ENTRIES) {
              truncated = true;
              return { entries, truncated };
            }
            entries.push({
              path: relPath,
              kind: targetStat.isDirectory() ? "directory" : "file",
            });
          }
        } catch {
          // Skip broken or unreadable symlinks.
        }
        continue;
      }
      const isDir = child.isDirectory();
      const isFile = child.isFile();
      if (!isDir && !isFile) continue;
      if (isDir && DEFAULT_IGNORED_DIRS.has(child.name)) continue;
      if (isIgnored(relPath, isDir)) continue;

      if (entries.length >= WORKSPACE_INDEX_MAX_ENTRIES) {
        truncated = true;
        return { entries, truncated };
      }

      entries.push({ path: relPath, kind: isDir ? "directory" : "file" });
      if (isDir) {
        stack.push({
          dir: pathService.join(current.dir, child.name),
          rel: relPath,
          ignores,
        });
      }
    }
  }

  return { entries, truncated };
}

export const make = Effect.fn("WorkspaceSearchIndex.make")(function* (
  cwd: string,
  _variant: WorkspaceSearchIndexVariant = "paths",
) {
  const hostIsWindows = yield* HostProcess.isWindows;
  const path = yield* Path.Path;
  const vcsProcess = yield* VcsProcess.VcsProcess;

  const stat = yield* Effect.tryPromise({
    try: () => NodeFSP.stat(cwd),
    catch: (cause) =>
      new WorkspaceSearchIndexCreateFailed({
        cwd,
        reason: "Workspace directory does not exist or is unreadable.",
        cause,
      }),
  });
  if (!stat.isDirectory()) {
    return yield* new WorkspaceSearchIndexCreateFailed({
      cwd,
      reason: "Workspace path is not a directory.",
    });
  }

  let cached: {
    readonly entries: ReadonlyArray<ProjectEntry>;
    readonly truncated: boolean;
    readonly scannedAt: number;
  } | null = null;

  const listViaGit = Effect.fn("WorkspaceSearchIndex.listViaGit")(function* () {
    const result = yield* vcsProcess
      .run({
        operation: "WorkspaceSearchIndex.listGitFiles",
        command: "git",
        args: ["-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        cwd,
        allowNonZeroExit: true,
        timeoutMs: 10_000,
        maxOutputBytes: 16 * 1024 * 1024,
      })
      .pipe(Effect.orElseSucceed(() => undefined));
    if (!result || result.exitCode !== 0 || result.stdoutTruncated) {
      return null;
    }
    const rawPaths = result.stdout.split("\0").filter((entry) => entry.length > 0);
    const truncated = rawPaths.length > WORKSPACE_INDEX_MAX_ENTRIES;
    const files: ProjectEntry[] = rawPaths
      .slice(0, WORKSPACE_INDEX_MAX_ENTRIES)
      .map((entry) => ({
        path: toPosixPath(entry, hostIsWindows),
        kind: "file" as const,
      }));
    return {
      entries: withDirectoryAncestors(files),
      truncated,
    };
  });

  const loadEntries = Effect.fn("WorkspaceSearchIndex.loadEntries")(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (cached !== null && now - cached.scannedAt < CACHE_TTL_MS) {
      return cached;
    }
    const gitEntries = yield* listViaGit();
    const scanned =
      gitEntries ??
      (yield* Effect.tryPromise({
        try: () => walkWorkspaceEntries(cwd, path),
        catch: (cause) =>
          new WorkspaceSearchIndexSearchFailed({
            cwd,
            queryLength: 0,
            pageSize: WORKSPACE_INDEX_MAX_ENTRIES,
            reason: "Failed to walk workspace directory.",
            cause,
          }),
      }));
    const sorted = scanned.entries.toSorted((left, right) => left.path.localeCompare(right.path));
    cached = { entries: sorted, truncated: scanned.truncated, scannedAt: now };
    return cached;
  });

  const refresh: WorkspaceSearchIndex["Service"]["refresh"] = Effect.fn(
    "WorkspaceSearchIndex.refresh",
  )(function* () {
    cached = null;
  });

  const list: WorkspaceSearchIndex["Service"]["list"] = Effect.fn("WorkspaceSearchIndex.list")(
    function* () {
      const data = yield* loadEntries();
      return { entries: [...data.entries], truncated: data.truncated };
    },
  );

  const search: WorkspaceSearchIndex["Service"]["search"] = Effect.fn(
    "WorkspaceSearchIndex.search",
  )(function* (rawQuery, limit, kind, imageOnly) {
    const data = yield* loadEntries();
    const normalizedQuery = rawQuery.trim().toLowerCase();
    const filtered = data.entries.filter((entry) => {
      if (kind !== undefined && entry.kind !== kind) return false;
      if (imageOnly && (entry.kind !== "file" || !isProjectFaviconPath(entry.path))) return false;
      return true;
    });

    if (normalizedQuery.length === 0) {
      return {
        entries: filtered.slice(0, limit),
        truncated: data.truncated || filtered.length > limit,
      };
    }

    const globRegex = globToRegExp(normalizedQuery);
    const scored: Array<{ readonly entry: ProjectEntry; readonly score: number }> = [];
    for (const entry of filtered) {
      const score = scoreSubsequenceMatch(entry.path.toLowerCase(), normalizedQuery);
      if (score !== null) {
        scored.push({ entry, score });
      } else if (globRegex !== null && globRegex.test(entry.path)) {
        scored.push({ entry, score: 1000 });
      }
    }
    scored.sort(
      (left, right) =>
        left.score - right.score ||
        left.entry.path.length - right.entry.path.length ||
        left.entry.path.localeCompare(right.entry.path),
    );
    return {
      entries: scored.slice(0, limit).map((item) => item.entry),
      truncated: data.truncated || scored.length > limit,
    };
  });

  const searchContents: WorkspaceSearchIndex["Service"]["searchContents"] = Effect.fn(
    "WorkspaceSearchIndex.searchContents",
  )(function* (input) {
    if (input.query.length === 0) {
      return { matches: [], truncated: false };
    }

    const data = yield* loadEntries();
    const { pattern, regexFallbackError } = compileSearchPattern(
      input.query,
      input.caseSensitive,
      input.useRegex,
    );

    const deadline = performance.now() + CONTENT_SEARCH_TIME_BUDGET_MS;
    const matches: Array<ProjectSearchContentsResult["matches"][number]> = [];
    let truncated = false;

    const files = data.entries.filter((entry) => entry.kind === "file");

    yield* Effect.promise(async (signal) => {
      for (const file of files) {
        if (signal.aborted || performance.now() >= deadline) {
          truncated = true;
          break;
        }
        if (matches.length >= input.limit) {
          truncated = true;
          break;
        }
        const absolutePath = path.join(cwd, file.path);
        let buffer: Buffer;
        try {
          const stat = await NodeFSP.stat(absolutePath);
          if (!stat.isFile() || stat.size === 0 || stat.size > CONTENT_SEARCH_MAX_FILE_BYTES) {
            continue;
          }
          buffer = await NodeFSP.readFile(absolutePath);
        } catch {
          continue;
        }
        if (buffer.includes(0)) continue;
        const lines = buffer.toString("utf8").split(/\r?\n/);
        let fileMatchCount = 0;
        for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
          const line = lines[lineIndex]!;
          const clippedLine =
            line.length > CONTENT_LINE_MAX_LENGTH ? line.slice(0, CONTENT_LINE_MAX_LENGTH) : line;
          pattern.lastIndex = 0;
          const ranges: Array<{ readonly start: number; readonly end: number }> = [];
          let match: RegExpExecArray | null;
          while ((match = pattern.exec(clippedLine)) !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (end === start) {
              pattern.lastIndex += 1;
              continue;
            }
            const range = { start, end };
            if (!input.wholeWord || isWholeWordRange(clippedLine, range)) {
              ranges.push(range);
            }
          }
          if (ranges.length === 0) continue;
          if (fileMatchCount >= CONTENT_SEARCH_MAX_MATCHES_PER_FILE) {
            truncated = true;
            break;
          }
          fileMatchCount += 1;
          matches.push({
            path: file.path,
            lineNumber: lineIndex + 1,
            lineContent: clippedLine,
            matchRanges: ranges,
          });
          if (matches.length >= input.limit) {
            truncated = true;
            break;
          }
        }
      }
    });

    return {
      matches: matches.slice(0, input.limit),
      truncated,
      ...(regexFallbackError !== undefined ? { regexFallbackError } : {}),
    };
  });

  return WorkspaceSearchIndex.of({ list, refresh, search, searchContents });
});

export const WORKSPACE_SEARCH_INDEX_VARIANTS = ["paths", "content"] as const;
export type WorkspaceSearchIndexVariant = (typeof WORKSPACE_SEARCH_INDEX_VARIANTS)[number];

export const workspaceSearchIndexKey = (cwd: string, variant: WorkspaceSearchIndexVariant) =>
  `${variant}\n${cwd}`;

function parseWorkspaceSearchIndexKey(key: string): {
  readonly cwd: string;
  readonly variant: WorkspaceSearchIndexVariant;
} {
  const separatorIndex = key.indexOf("\n");
  return {
    variant: key.slice(0, separatorIndex) as WorkspaceSearchIndexVariant,
    cwd: key.slice(separatorIndex + 1),
  };
}

/** @public */
export const layer = (key: string) => {
  const { cwd, variant } = parseWorkspaceSearchIndexKey(key);
  return Layer.effect(WorkspaceSearchIndex, make(cwd, variant));
};

export class WorkspaceSearchIndexMap extends LayerMap.Service<WorkspaceSearchIndexMap>()(
  "t3/workspace/WorkspaceSearchIndexMap",
  {
    lookup: layer,
    idleTimeToLive: WORKSPACE_INDEX_IDLE_TTL,
  },
) {}
