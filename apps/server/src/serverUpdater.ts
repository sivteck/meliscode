// GitHub Releases update checker and SHA-256 + ML-DSA-65 verified seamless self-updater.

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  type ServerNpmRelease,
  ServerNpmReleaseError,
  ServerSelfUpdateError,
  type ServerSelfUpdateProgressEvent,
  type ServerSelfUpdateProgressStage,
  type ServerSelfUpdateResult,
} from "@t3tools/contracts";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const DEFAULT_RELEASES_API_BASE = "https://api.github.com/repos/sivteck/meliscode/releases";
const DEFAULT_RELEASES_DOWNLOAD_BASE = "https://github.com/sivteck/meliscode/releases/download";
const PQC_DOMAIN_PREFIX = Buffer.from("meliscode-release-v1\0", "utf8");
const RELEASE_CACHE_TTL_MS = 5 * 60 * 1000;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const MELISCODE_RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MIIHsjALBglghkgBZQMEAxIDggehAJHs37nRHmJ6ZyYJxb/18JUajVT9WH2+Xjf2
e8Ng2bdCeu0oCiHvqLSZFs6+pmWZBhqKFMaTlt7uF+yh2AQsXBxMZ/f1ClPudJ20
Sv1bvQSFSQQKTTTZ21ajWgYhZMeE5mRcpH0VfgUVvQL+PHeLN/C8QQS3iayhtPH9
3/7w1FCGBMkOO4etJQg/9kbfdbib/gp5HYPieOF7OxsCkQjsaUtsiSHtFj/RAZVP
ydsAv0JUaaDOv2PreM9KQr+KK6qRhOdCRw9oZRpCHsMUWGtBeJEpNOiF2P8jFKr1
4d6K1nyyz6Qk1rRTdQuN5JOMZqFZjHEk9PgCNYRXeitRbp0CBbAQKKzzxplz0hF/
GoLThoGyLvlnaBofOccinkMW8ttoYihc06i8fWGmAlaSXlYcgFvff5F51ZdO5z0L
nHdaScCrX5fqdDBlU9HsTNnuh/7F/jXn+CLgB0vg1Z4ab8FNwj5ROIysEbvU1zkX
PgCoA4asLD65VZ38Zt1zBfLGz/fuXwZgSPupP43JNtWc9boS6I9PcdwdyGxwQ7z7
5El9cwenyz5Rdxs+pLuHpHSWrfh7LsLlhqqvj4+COV3IK52HnENaIMTbOqfecdwg
PzcWtZH6LIqfkx6T+5qlsuWcWfvsEvr7BaJegINqKZvUGLDYxu0XAfZtqz0SWeP3
QeoZmEh7h2Ha5xA4Ib1gZ8y89ZaG4qfQb9/nYGSBX1oFz6vvIorzjCbohodIipQQ
+hNd/8YGWVBtMWvj0wJljh+wKWefLsf6gssAEZ71rZ0nM46vL/IThoW5RXcF7pdy
wMpPpbkqVksViGbBXNjNt7XlZHgv3OlCaKlHVnDht3xtin8qsDVWybo0UF/PwiqL
OIwXVj8h7gu9RNO+1AIIRuNptwob6S2Mxi23988wXrBCQCmlBfOskjd+a/hIEqRt
AvktOFpkF5w6fJuJOxoICPHGFHcNHKxHy6Yu9TpqGlaUgUkw0GFtuUaFfvC8LKq7
iz4YVyzBk97Ai3poiP7tWiweWYMTl5+EsXTnw3iktulE/TGI+/MK4uinHLMn/elu
E9wwvL1rvzngjE9CoPd7UxsOYnIZ1bpYDplRW/CmIP/KDyqR+CReY0P/p8Q+PmGL
wv4HUwrdv1oNxj37sAIXSoTg7T3sQ6inx7Uwnqw4jxwOzYbNWIyndKjWKCzaRdoE
1HYX2HbxWvojJNm/h6NYPLgtn8uCvoY4aA2zauS0Yrkw4LPXZkXvDtajAlCROJY8
pUOchLNa8nIf47ZU5P1SjtMVy0hYF9/kx7N9as8nW72L3aYjYFCHaa5yzNV9qvVm
pXQaaZi+TymfACxnnwSsP1o3IML+oGnWOsQs3+Xn+wlx+Mow5i2gtc/SD0HxLjDp
qc8FkZIJgjM6apfXes19SR/ZAUOHZMJkIvoyaz17UqsWo35u8kmxhRs6DSbbNu1N
2IkfRowa3qGo2twBd0yZymAUvxB7oKqpZ21DppMhNnipEIH7V0YlHkQYQxaeAVJW
sYZP9A7eUXOy4vWdbfiyTe8VW1UUWyRQaFD1h7N7AFhIkMX1D9rkTrxBIh7Wgi4/
9In1cVPj/BnjTqtu48JbREMg4LDuGfv9URzk4nl8D28D7Ch+dbaJjEFdzn8VsHSl
XtD/JqWgUQxAI3/CGVN5axRb49quaBrsOzhvhh8PDhFMo2+tak8Bx5onn5OK6qiM
5V+1SFyIobddIgkCCFHYUS/ry/VfkfHUu8aoblzZRywUGIpDamxJCvQdsTQ5y+fo
qRJu260n9dhcuf6gV9+WeoOdUcCHaxx3myFBkz8MPR53oidlzQe2mycFrMSuJ32w
E3RiwwRajznD/ty2IQSAwwXM6RebfgJINhgrK7FL8bnSvdq9aw6crzgurP6V+6gt
u4GNDavAg07tZ5MSJTzxX8J4wC/4LP0DqL2rmnJl3nm/Bq3NIdXMKyKmNM/8LdvM
XP2EhZplLSpLe2sarOexmX9koVMOZJt8Szrnl3ROwAHFR0/t6xM/RoXFQpCtMeLq
V5Nz0SZSATzb2alldhMul9fpMVXoGPOzCDF0ggMkYHIiY6g6/Dj4pnc8jOwUeH36
Z7Vvi0iEI/lcc421j8vMF0w1MRe6/4VX9bCGkfOGrEZu1edg3zikWxC+fIyHKs6A
hOF07E/GKT1nEa8SAnarBMUD1y+f/FAsu15wNsxRGIgfvjQjIswrKwBl92k5As12
OdvSpraaMhryWSQ4VuKBHUSFuGbZJiM6judlyEdH7TZtmJmF0jZ55sTn700W29YH
Jd1zngT6sdF1UzLIGD45oFL7VQ9NdMtUiJ6Nbz72lov/hRsgQRdGh/T2oWo4l0Ta
uO1fLCDdHYauwm3SRvfXqVZoAPWMMQXt91wusLwfDC+VWv6qUm06AVWzev6D1/N3
V0MQM37kctmbg/CjuQdrwVCzVs90O0yMxe19GpuIRjZF0sVI01MW7+kLi4wk7jCm
6WAN5OJyUB51AaLSPJ1wl4WjG9mSqX0OjeLOdpWwA05xdHmw3cyLo9z3FKIsHgkX
1sKNDX3jtEoQZG18zKCBdTiv8NafUy3a8LPKhkTq3Lt9t74wiph19FXvDEr8KUy7
LLQTcdVt
-----END PUBLIC KEY-----`;

export interface ReleaseAssetSpec {
  readonly mode: "native" | "js";
  readonly stem: string;
  readonly archive: string;
}

export function selectReleaseAsset(
  version: string,
  platform: string,
  arch: string,
  isAlpine: boolean,
): ReleaseAssetSpec {
  const cleanVersion = version.replace(/^v/, "");
  if (platform === "darwin" && arch === "arm64") {
    const stem = `meliscode-${cleanVersion}-darwin-arm64`;
    return { mode: "native", stem, archive: `${stem}.tar.gz` };
  }
  if (platform === "linux" && arch === "x64" && !isAlpine) {
    const stem = `meliscode-${cleanVersion}-linux-x64`;
    return { mode: "native", stem, archive: `${stem}.tar.gz` };
  }
  if (platform === "linux" && arch === "arm64" && isAlpine) {
    const stem = `meliscode-${cleanVersion}-linux-arm64-musl`;
    return { mode: "native", stem, archive: `${stem}.tar.gz` };
  }
  return { mode: "js", stem: "meliscode-server", archive: "meliscode-server.tar.gz" };
}

export function verifyMlDsa65Signature(
  payload: Buffer,
  sigBase64: string,
  publicKeyPem = MELISCODE_RELEASE_PUBLIC_KEY_PEM,
): boolean {
  try {
    const publicKey = NodeCrypto.createPublicKey(publicKeyPem);
    const sig = Buffer.from(sigBase64.trim(), "base64");
    return NodeCrypto.verify(null, Buffer.concat([PQC_DOMAIN_PREFIX, payload]), publicKey, sig);
  } catch {
    return false;
  }
}

export function isInstalledRuntimeLayout(meliscodeHome: string, execPath: string): boolean {
  const runtimeDir = NodePath.resolve(meliscodeHome, "runtime");
  const resolvedExec = NodePath.resolve(execPath);
  return resolvedExec.startsWith(`${runtimeDir}${NodePath.sep}`);
}

const releaseCache = new Map<
  string,
  { readonly value: ServerNpmRelease | null; readonly at: number }
>();

export function clearReleaseCache(): void {
  releaseCache.clear();
}

export interface ReleaseLookupOptions {
  readonly apiBase?: string;
  readonly bypassCache?: boolean;
}

async function fetchGitHubRelease(
  spec: string,
  options?: ReleaseLookupOptions,
): Promise<ServerNpmRelease | null> {
  const apiBase = (options?.apiBase ?? DEFAULT_RELEASES_API_BASE).replace(/\/+$/, "");
  const cacheKey = `${apiBase}:${spec}`;
  const now = Date.now();
  if (!options?.bypassCache) {
    const cached = releaseCache.get(cacheKey);
    if (cached !== undefined && now - cached.at < RELEASE_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const url =
    spec === "latest" || spec === "nightly"
      ? `${apiBase}/latest`
      : `${apiBase}/tags/v${spec.replace(/^v/, "")}`;
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "MelisCode-Updater",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) {
    releaseCache.set(cacheKey, { value: null, at: now });
    return null;
  }
  if (!response.ok) {
    throw new Error(`GitHub Releases returned HTTP ${response.status}`);
  }
  const data = (await response.json()) as { tag_name?: unknown };
  const rawTag = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
  const version = rawTag.replace(/^v/, "");
  if (!SEMVER_PATTERN.test(version)) {
    return null;
  }
  const result: ServerNpmRelease = { version };
  releaseCache.set(cacheKey, { value: result, at: now });
  return result;
}

export const checkLatestGitHubRelease = (
  spec: string,
  options?: ReleaseLookupOptions,
): Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError> =>
  Effect.tryPromise({
    try: () => fetchGitHubRelease(spec, options),
    catch: (cause) =>
      new ServerNpmReleaseError({
        reason: cause instanceof Error ? cause.message : String(cause),
      }),
  });

export interface SelfUpdateOptions {
  readonly targetVersion: string;
  readonly currentVersion?: string;
  readonly meliscodeHome: string;
  readonly platform: string;
  readonly arch: string;
  readonly isAlpine?: boolean;
  readonly releasesApiBase?: string;
  readonly releasesDownloadBase?: string;
  readonly downloadBase?: string;
  readonly publicKeyPem?: string;
  readonly requirePqcSignature?: boolean;
  readonly onStage?: (stage: ServerSelfUpdateProgressStage) => void;
  readonly scheduleRespawn?: (nextExecPath: string, mode: "native" | "js") => void;
}

async function resolveSelfUpdateTargetVersion(options: SelfUpdateOptions): Promise<string> {
  const rawTarget = options.targetVersion.trim();
  const cleanCurrent = options.currentVersion?.trim().replace(/^v/, "");
  const isLatestAlias = rawTarget === "latest";
  const cleanRequested = rawTarget.replace(/^v/, "");

  if (!isLatestAlias && !SEMVER_PATTERN.test(cleanRequested)) {
    throw new Error(`Invalid target version: ${options.targetVersion}`);
  }

  // Explicit single-version mirror override skips GitHub release lookup.
  if (options.downloadBase !== undefined && !isLatestAlias) {
    return cleanRequested;
  }

  const lookupOptions: ReleaseLookupOptions = {
    ...(options.releasesApiBase === undefined ? {} : { apiBase: options.releasesApiBase }),
    bypassCache: true,
  };

  if (!isLatestAlias) {
    const exact = await fetchGitHubRelease(cleanRequested, lookupOptions);
    if (exact !== null) {
      if (cleanCurrent && compareSemverVersions(exact.version, cleanCurrent) === 0) {
        throw new Error(`MelisCode v${cleanCurrent} is already up to date.`);
      }
      return exact.version;
    }
  }

  // Official T3 clients send upstream T3 versions (e.g. 0.1.17) that do not exist in
  // sivteck/meliscode; resolve against the latest MelisCode release instead of failing with 404.
  const latest = await fetchGitHubRelease("latest", lookupOptions);
  if (latest === null) {
    throw new Error("No MelisCode release found on GitHub.");
  }
  if (cleanCurrent && compareSemverVersions(latest.version, cleanCurrent) <= 0) {
    throw new Error(
      `MelisCode v${cleanCurrent} is already up to date (latest release is v${latest.version}).`,
    );
  }
  return latest.version;
}

export const performSelfUpdate = (
  options: SelfUpdateOptions,
): Effect.Effect<ServerSelfUpdateResult, ServerSelfUpdateError> =>
  Effect.tryPromise({
    try: async () => {
      const cleanVersion = await resolveSelfUpdateTargetVersion(options);
      const isAlpine = options.isAlpine ?? NodeFS.existsSync("/etc/alpine-release");
      const asset = selectReleaseAsset(cleanVersion, options.platform, options.arch, isAlpine);
      const releasesDownloadBase = (
        options.releasesDownloadBase ?? DEFAULT_RELEASES_DOWNLOAD_BASE
      ).replace(/\/+$/, "");
      const downloadBase = (
        options.downloadBase ?? `${releasesDownloadBase}/v${cleanVersion}`
      ).replace(/\/+$/, "");

      options.onStage?.("downloading");

      const archiveRes = await fetch(`${downloadBase}/${asset.archive}`, {
        headers: { "User-Agent": "MelisCode-Updater" },
        signal: AbortSignal.timeout(120_000),
      });
      if (!archiveRes.ok) {
        throw new Error(`Failed to download ${asset.archive} (HTTP ${archiveRes.status})`);
      }
      const archiveBytes = Buffer.from(await archiveRes.arrayBuffer());

      const shaRes = await fetch(`${downloadBase}/${asset.archive}.sha256`, {
        headers: { "User-Agent": "MelisCode-Updater" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!shaRes.ok) {
        throw new Error(`Missing checksum file ${asset.archive}.sha256 (HTTP ${shaRes.status})`);
      }
      const shaBytes = Buffer.from(await shaRes.arrayBuffer());
      const expectedSha = shaBytes.toString("utf8").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      const actualSha = NodeCrypto.createHash("sha256").update(archiveBytes).digest("hex");
      if (!expectedSha || expectedSha !== actualSha) {
        throw new Error(
          `SHA-256 mismatch for ${asset.archive} (expected ${expectedSha}, got ${actualSha})`,
        );
      }

      // Verify optional (or required) NIST FIPS 204 ML-DSA-65 signature over the checksum file.
      const sigRes = await fetch(`${downloadBase}/${asset.archive}.sha256.mldsa65.sig`, {
        headers: { "User-Agent": "MelisCode-Updater" },
        signal: AbortSignal.timeout(15_000),
      });
      if (sigRes.ok) {
        const sigText = await sigRes.text();
        if (!verifyMlDsa65Signature(shaBytes, sigText, options.publicKeyPem)) {
          throw new Error(`Invalid ML-DSA-65 signature for ${asset.archive}.sha256`);
        }
      } else if (options.requirePqcSignature) {
        throw new Error(`Missing required ML-DSA-65 signature for ${asset.archive}.sha256`);
      }

      options.onStage?.("installing");

      const runtimeDir = NodePath.join(options.meliscodeHome, "runtime");
      NodeFS.mkdirSync(runtimeDir, { recursive: true });
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "meliscode-update-"));
      try {
        const archivePath = NodePath.join(tmpDir, asset.archive);
        NodeFS.writeFileSync(archivePath, archiveBytes);
        NodeChildProcess.execFileSync("tar", ["-xzf", archivePath, "-C", tmpDir], {
          stdio: "pipe",
        });

        const extractedDir = NodePath.join(tmpDir, asset.stem);
        const expectedEntry =
          asset.mode === "native"
            ? NodePath.join(extractedDir, "meliscode")
            : NodePath.join(extractedDir, "dist", "bin.mjs");
        if (!NodeFS.existsSync(expectedEntry)) {
          throw new Error(
            `Extracted archive is missing ${NodePath.relative(extractedDir, expectedEntry)}`,
          );
        }

        const currentDir = NodePath.join(runtimeDir, "current");
        const previousDir = NodePath.join(runtimeDir, "previous");
        const nextDir = NodePath.join(runtimeDir, `next-${Date.now()}`);
        NodeFS.cpSync(extractedDir, nextDir, { recursive: true });
        NodeFS.rmSync(previousDir, { recursive: true, force: true });
        if (NodeFS.existsSync(currentDir)) {
          NodeFS.renameSync(currentDir, previousDir);
        }
        try {
          NodeFS.renameSync(nextDir, currentDir);
        } catch (swapError) {
          if (NodeFS.existsSync(previousDir) && !NodeFS.existsSync(currentDir)) {
            NodeFS.renameSync(previousDir, currentDir);
          }
          throw swapError;
        }

        const nextExecPath =
          asset.mode === "native"
            ? NodePath.join(currentDir, "meliscode")
            : NodePath.join(currentDir, "dist", "bin.mjs");
        options.scheduleRespawn?.(nextExecPath, asset.mode);

        return {
          targetVersion: cleanVersion,
          method: "respawn",
        } satisfies ServerSelfUpdateResult;
      } finally {
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    catch: (cause) =>
      new ServerSelfUpdateError({
        reason: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });

export function scheduleServerRespawn(nextExecPath: string, mode: "native" | "js"): void {
  const command = mode === "native" ? nextExecPath : process.execPath;
  const args = mode === "native" ? process.argv.slice(2) : [nextExecPath, ...process.argv.slice(2)];
  setTimeout(() => {
    const child = NodeChildProcess.spawn(command, args, {
      detached: true,
      stdio: "inherit",
      env: process.env,
    });
    child.unref();
    process.exit(0);
  }, 300);
}

export const performSelfUpdateStream = (
  options: Omit<SelfUpdateOptions, "onStage">,
): Stream.Stream<ServerSelfUpdateProgressEvent, ServerSelfUpdateError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<ServerSelfUpdateProgressEvent, ServerSelfUpdateError>();
      yield* performSelfUpdate({
        ...options,
        onStage: (stage) => {
          Queue.offerUnsafe(queue, { type: "progress", stage });
        },
      }).pipe(
        Effect.tap((result) => Queue.offer(queue, { type: "complete", result })),
        Effect.tap(() => Queue.end(queue)),
        Effect.catch((error) => Queue.fail(queue, error)),
        Effect.forkDetach,
      );
      return Stream.fromQueue(queue);
    }),
  );
