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

const leakedViteVars = Object.keys(process.env).filter(
  (key) => key.startsWith("VITE_") && process.env[key]?.trim(),
);
if (leakedViteVars.length > 0) {
  console.error(
    `Refusing to package release with VITE_* env vars set: ${leakedViteVars.join(", ")}`,
  );
  process.exit(1);
}

const FORBIDDEN_STAGE_FILES = /(^|\/)(\.env(\..+)?|.*\.(key|pem|p12))$/i;
function assertNoSecretsInStage(dir) {
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      assertNoSecretsInStage(full);
    } else if (FORBIDDEN_STAGE_FILES.test(entry.name)) {
      console.error(`Refusing to package forbidden secret/key file: ${full}`);
      process.exit(1);
    }
  }
}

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

  assertNoSecretsInStage(stageDir);

  NodeFS.mkdirSync(outDir, { recursive: true });
  const archiveName = "meliscode-server.tar.gz";
  const archivePath = NodePath.join(outDir, archiveName);
  const tarFlags =
    NodeOS.platform() === "darwin"
      ? [
          "--no-xattrs",
          "--no-mac-metadata",
          "--no-acls",
          "--no-fflags",
          "--uid",
          "0",
          "--gid",
          "0",
          "--uname",
          "",
          "--gname",
          "",
        ]
      : ["--no-xattrs", "--no-acls", "--no-selinux", "--owner=0", "--group=0", "--numeric-owner"];
  NodeChildProcess.execFileSync(
    "tar",
    [...tarFlags, "-czf", archivePath, "-C", stageRoot, "meliscode-server"],
    {
      stdio: "inherit",
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    },
  );

  const hash = NodeCrypto.createHash("sha256")
    .update(NodeFS.readFileSync(archivePath))
    .digest("hex");
  const shaPath = `${archivePath}.sha256`;
  NodeFS.writeFileSync(shaPath, `${hash}  ${archiveName}\n`);

  const pqcKeyPath =
    process.env.MELISCODE_PQC_KEY ||
    NodePath.join(
      NodeOS.homedir(),
      ".config",
      "meliscode-release-keys",
      "meliscode-release-mldsa65.key",
    );
  if (NodeFS.existsSync(pqcKeyPath)) {
    NodeChildProcess.execFileSync(
      process.execPath,
      [NodePath.join(repoRoot, "scripts", "pqc-sign.mjs"), "sign", shaPath, "--key", pqcKeyPath],
      { stdio: "inherit" },
    );
  }

  const sizeMb = (NodeFS.statSync(archivePath).size / (1024 * 1024)).toFixed(1);
  console.log(`\nPackaged ${archivePath} (${sizeMb} MB, sha256: ${hash})`);
} finally {
  NodeFS.rmSync(stageRoot, { recursive: true, force: true });
}
