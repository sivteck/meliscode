#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const repoRoot = NodePath.resolve(__dirname, "..");
const serverDir = NodePath.join(repoRoot, "apps", "server");
const serverDistDir = NodePath.join(serverDir, "dist");
const outDir = NodePath.join(repoRoot, "dist");

if (
  !NodeFS.existsSync(NodePath.join(serverDistDir, "bin.mjs")) ||
  !NodeFS.existsSync(NodePath.join(serverDistDir, "client", "index.html"))
) {
  console.error("Missing server build. Run `vp run build:server` first.");
  process.exit(1);
}

const serverPkg = JSON.parse(NodeFS.readFileSync(NodePath.join(serverDir, "package.json"), "utf8"));
const version = process.env.MELISCODE_VERSION?.replace(/^v/, "") || serverPkg.version;
const stageRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "meliscode-server-stage-"));
const stageDir = NodePath.join(stageRoot, "meliscode-server");

try {
  NodeFS.mkdirSync(stageDir, { recursive: true });

  // Copy built server + bundled web UI without sourcemaps to keep the archive lean.
  NodeFS.cpSync(serverDistDir, NodePath.join(stageDir, "dist"), {
    recursive: true,
    filter: (src) => !src.endsWith(".map"),
  });

  // Resolve non-workspace runtime dependencies from pnpm's node_modules tree.
  const runtimeDeps = Object.fromEntries(
    Object.entries(serverPkg.dependencies ?? {}).filter(
      ([, spec]) => !String(spec).startsWith("workspace:"),
    ),
  );
  const resolvedDeps = {};
  const serverNodeModules = NodePath.join(serverDir, "node_modules");
  for (const name of Object.keys(runtimeDeps)) {
    const pkgJsonPath = NodePath.join(serverNodeModules, name, "package.json");
    if (NodeFS.existsSync(pkgJsonPath)) {
      resolvedDeps[name] = JSON.parse(NodeFS.readFileSync(pkgJsonPath, "utf8")).version;
    } else {
      resolvedDeps[name] = runtimeDeps[name];
    }
  }

  NodeFS.writeFileSync(
    NodePath.join(stageDir, "package.json"),
    `${JSON.stringify(
      {
        name: "meliscode-server",
        version,
        private: true,
        type: "module",
        bin: {
          meliscode: "./dist/bin.mjs",
        },
        dependencies: resolvedDeps,
      },
      null,
      2,
    )}\n`,
  );

  // Install pure-JS production dependencies into the staged directory (no symlinks or lifecycle scripts).
  NodeChildProcess.execFileSync(
    "npm",
    ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
    {
      cwd: stageDir,
      stdio: "inherit",
    },
  );

  NodeFS.mkdirSync(outDir, { recursive: true });
  const archiveName = "meliscode-server.tar.gz";
  const archivePath = NodePath.join(outDir, archiveName);
  NodeChildProcess.execFileSync("tar", ["-czf", archivePath, "-C", stageRoot, "meliscode-server"], {
    stdio: "inherit",
  });

  const hash = NodeCrypto.createHash("sha256")
    .update(NodeFS.readFileSync(archivePath))
    .digest("hex");
  NodeFS.writeFileSync(`${archivePath}.sha256`, `${hash}  ${archiveName}\n`);

  const sizeMb = (NodeFS.statSync(archivePath).size / (1024 * 1024)).toFixed(1);
  console.log(`\nPackaged ${archivePath} (${sizeMb} MB, sha256: ${hash})`);
} finally {
  NodeFS.rmSync(stageRoot, { recursive: true, force: true });
}
