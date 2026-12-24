import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  checkLatestGitHubRelease,
  clearReleaseCache,
  performSelfUpdate,
  selectReleaseAsset,
} from "./serverUpdater.ts";

const PQC_DOMAIN_PREFIX = Buffer.from("meliscode-release-v1\0", "utf8");

function startMockServer(
  handler: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => void,
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = NodeHttp.createServer(handler);
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        reject(new Error("Unexpected server address"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

describe("serverUpdater", () => {
  afterEach(() => {
    clearReleaseCache();
  });

  it("selects the right release archive per platform, arch, and musl", () => {
    expect(selectReleaseAsset("0.1.2", "darwin", "arm64", false)).toEqual({
      mode: "native",
      stem: "meliscode-0.1.2-darwin-arm64",
      archive: "meliscode-0.1.2-darwin-arm64.tar.gz",
    });
    expect(selectReleaseAsset("0.1.2", "linux", "x64", false)).toEqual({
      mode: "native",
      stem: "meliscode-0.1.2-linux-x64",
      archive: "meliscode-0.1.2-linux-x64.tar.gz",
    });
    expect(selectReleaseAsset("0.1.2", "linux", "x64", true)).toEqual({
      mode: "js",
      stem: "meliscode-server",
      archive: "meliscode-server.tar.gz",
    });
    expect(selectReleaseAsset("0.1.2", "linux", "arm64", true)).toEqual({
      mode: "native",
      stem: "meliscode-0.1.2-linux-arm64-musl",
      archive: "meliscode-0.1.2-linux-arm64-musl.tar.gz",
    });
    expect(selectReleaseAsset("0.1.2", "linux", "arm64", false)).toEqual({
      mode: "js",
      stem: "meliscode-server",
      archive: "meliscode-server.tar.gz",
    });
  });

  it("checks latest GitHub release and strips leading v", async () => {
    const mock = await startMockServer((req, res) => {
      if (req.url === "/releases/latest") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ tag_name: "v0.1.5" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    try {
      const latest = await Effect.runPromise(
        checkLatestGitHubRelease("latest", { apiBase: `${mock.url}/releases`, bypassCache: true }),
      );
      expect(latest).toEqual({ version: "0.1.5" });

      const missing = await Effect.runPromise(
        checkLatestGitHubRelease("9.9.9", { apiBase: `${mock.url}/releases`, bypassCache: true }),
      );
      expect(missing).toBeNull();
    } finally {
      await mock.close();
    }
  });

  it("downloads, verifies SHA-256 + ML-DSA-65 signature, swaps runtime, and rejects tampering", async () => {
    const tmpRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mc-updater-test-"));
    const homeDir = NodePath.join(tmpRoot, "home");
    const stageDir = NodePath.join(tmpRoot, "stage", "meliscode-0.2.0-darwin-arm64");
    NodeFS.mkdirSync(stageDir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(stageDir, "meliscode"), "#!/bin/sh\necho v0.2.0\n", {
      mode: 0o755,
    });
    const archivePath = NodePath.join(tmpRoot, "meliscode-0.2.0-darwin-arm64.tar.gz");
    NodeChildProcess.execFileSync(
      "tar",
      ["-czf", archivePath, "-C", NodePath.join(tmpRoot, "stage"), "meliscode-0.2.0-darwin-arm64"],
      { stdio: "pipe" },
    );
    const archiveBytes = NodeFS.readFileSync(archivePath);
    const shaHex = NodeCrypto.createHash("sha256").update(archiveBytes).digest("hex");
    const shaBytes = Buffer.from(`${shaHex}  meliscode-0.2.0-darwin-arm64.tar.gz\n`, "utf8");

    const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ml-dsa-65");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const validSig = NodeCrypto.sign(
      null,
      Buffer.concat([PQC_DOMAIN_PREFIX, shaBytes]),
      privateKey,
    ).toString("base64");

    let serveBadSig = false;
    const mock = await startMockServer((req, res) => {
      if (req.url === "/meliscode-0.2.0-darwin-arm64.tar.gz") {
        res.writeHead(200);
        res.end(archiveBytes);
        return;
      }
      if (req.url === "/meliscode-0.2.0-darwin-arm64.tar.gz.sha256") {
        res.writeHead(200);
        res.end(shaBytes);
        return;
      }
      if (req.url === "/meliscode-0.2.0-darwin-arm64.tar.gz.sha256.mldsa65.sig") {
        res.writeHead(200);
        res.end(serveBadSig ? Buffer.from("tampered").toString("base64") : validSig);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const stages: string[] = [];
      let respawnTarget = "";
      const result = await Effect.runPromise(
        performSelfUpdate({
          targetVersion: "0.2.0",
          meliscodeHome: homeDir,
          platform: "darwin",
          arch: "arm64",
          isAlpine: false,
          downloadBase: mock.url,
          publicKeyPem,
          requirePqcSignature: true,
          onStage: (stage) => stages.push(stage),
          scheduleRespawn: (nextExecPath) => {
            respawnTarget = nextExecPath;
          },
        }),
      );
      expect(result).toEqual({ targetVersion: "0.2.0", method: "respawn" });
      expect(stages).toEqual(["downloading", "installing"]);
      expect(respawnTarget).toBe(NodePath.join(homeDir, "runtime", "current", "meliscode"));
      expect(NodeFS.existsSync(respawnTarget)).toBe(true);

      serveBadSig = true;
      const badExit = await Effect.runPromiseExit(
        performSelfUpdate({
          targetVersion: "0.2.0",
          meliscodeHome: homeDir,
          platform: "darwin",
          arch: "arm64",
          isAlpine: false,
          downloadBase: mock.url,
          publicKeyPem,
          requirePqcSignature: true,
        }),
      );
      expect(badExit._tag).toBe("Failure");
    } finally {
      await mock.close();
      NodeFS.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("reports already up to date when an upstream T3 version is requested on the latest MelisCode release", async () => {
    const tmpRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mc-updater-latest-"));
    let downloaded = false;
    let respawned = false;
    const mock = await startMockServer((req, res) => {
      if (req.url === "/releases/latest") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ tag_name: "v0.1.7" }));
        return;
      }
      if (req.url?.startsWith("/download/")) {
        downloaded = true;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const error = await Effect.runPromise(
        performSelfUpdate({
          targetVersion: "0.1.17",
          currentVersion: "0.1.7",
          meliscodeHome: tmpRoot,
          platform: "darwin",
          arch: "arm64",
          isAlpine: false,
          releasesApiBase: `${mock.url}/releases`,
          releasesDownloadBase: `${mock.url}/download`,
          scheduleRespawn: () => {
            respawned = true;
          },
        }).pipe(Effect.flip),
      );
      expect(error.reason).toBe("MelisCode v0.1.7 is already up to date (latest release is v0.1.7).");
      expect(downloaded).toBe(false);
      expect(respawned).toBe(false);
    } finally {
      await mock.close();
      NodeFS.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("falls back to the latest newer MelisCode release when an upstream T3 version does not exist", async () => {
    const tmpRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mc-updater-fallback-"));
    const homeDir = NodePath.join(tmpRoot, "home");
    const stageDir = NodePath.join(tmpRoot, "stage", "meliscode-0.1.8-darwin-arm64");
    NodeFS.mkdirSync(stageDir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(stageDir, "meliscode"), "#!/bin/sh\necho v0.1.8\n", {
      mode: 0o755,
    });
    const archivePath = NodePath.join(tmpRoot, "meliscode-0.1.8-darwin-arm64.tar.gz");
    NodeChildProcess.execFileSync(
      "tar",
      ["-czf", archivePath, "-C", NodePath.join(tmpRoot, "stage"), "meliscode-0.1.8-darwin-arm64"],
      { stdio: "pipe" },
    );
    const archiveBytes = NodeFS.readFileSync(archivePath);
    const shaHex = NodeCrypto.createHash("sha256").update(archiveBytes).digest("hex");
    const shaBytes = Buffer.from(`${shaHex}  meliscode-0.1.8-darwin-arm64.tar.gz\n`, "utf8");

    const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ml-dsa-65");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const validSig = NodeCrypto.sign(
      null,
      Buffer.concat([PQC_DOMAIN_PREFIX, shaBytes]),
      privateKey,
    ).toString("base64");

    const mock = await startMockServer((req, res) => {
      if (req.url === "/releases/latest") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ tag_name: "v0.1.8" }));
        return;
      }
      if (req.url === "/download/v0.1.8/meliscode-0.1.8-darwin-arm64.tar.gz") {
        res.writeHead(200);
        res.end(archiveBytes);
        return;
      }
      if (req.url === "/download/v0.1.8/meliscode-0.1.8-darwin-arm64.tar.gz.sha256") {
        res.writeHead(200);
        res.end(shaBytes);
        return;
      }
      if (req.url === "/download/v0.1.8/meliscode-0.1.8-darwin-arm64.tar.gz.sha256.mldsa65.sig") {
        res.writeHead(200);
        res.end(validSig);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      let respawnTarget = "";
      const result = await Effect.runPromise(
        performSelfUpdate({
          targetVersion: "0.1.17",
          currentVersion: "0.1.7",
          meliscodeHome: homeDir,
          platform: "darwin",
          arch: "arm64",
          isAlpine: false,
          releasesApiBase: `${mock.url}/releases`,
          releasesDownloadBase: `${mock.url}/download`,
          publicKeyPem,
          requirePqcSignature: true,
          scheduleRespawn: (nextExecPath) => {
            respawnTarget = nextExecPath;
          },
        }),
      );
      expect(result).toEqual({ targetVersion: "0.1.8", method: "respawn" });
      expect(respawnTarget).toBe(NodePath.join(homeDir, "runtime", "current", "meliscode"));
      expect(NodeFS.existsSync(respawnTarget)).toBe(true);
    } finally {
      await mock.close();
      NodeFS.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
