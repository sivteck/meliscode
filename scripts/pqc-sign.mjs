#!/usr/bin/env node
// NIST FIPS 204 ML-DSA-65 release signing & verification (Node 26+ native node:crypto).

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ALGORITHM = "ml-dsa-65";
const DOMAIN_PREFIX = Buffer.from("meliscode-release-v1\0", "utf8");

function die(message) {
  console.error(`pqc-sign: ${message}`);
  process.exit(1);
}

function getFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function readTargetPayload(filePath) {
  const raw = NodeFS.readFileSync(filePath);
  return Buffer.concat([DOMAIN_PREFIX, raw]);
}

const [, , cmd, ...rest] = process.argv;

if (cmd === "keygen") {
  const outDir = NodePath.resolve(rest[0] || ".");
  NodeFS.mkdirSync(outDir, { recursive: true });
  const privPath = NodePath.join(outDir, "meliscode-release-mldsa65.key");
  const pubPath = NodePath.join(outDir, "meliscode-release-mldsa65.pub");

  if (NodeFS.existsSync(privPath) || NodeFS.existsSync(pubPath)) {
    die(`refusing to overwrite existing key files in ${outDir}`);
  }

  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync(ALGORITHM);
  NodeFS.writeFileSync(privPath, privateKey.export({ type: "pkcs8", format: "pem" }), {
    mode: 0o600,
  });
  NodeFS.writeFileSync(pubPath, publicKey.export({ type: "spki", format: "pem" }), {
    mode: 0o644,
  });
  console.log(`Generated ${ALGORITHM} keypair:`);
  console.log(`  private (KEEP OFFLINE/LOCAL, never commit): ${privPath}`);
  console.log(`  public  (safe to publish):                  ${pubPath}`);
} else if (cmd === "sign") {
  const filePath = rest[0];
  const keyPath = getFlag(rest, "--key");
  const sigPath = getFlag(rest, "--out") || `${filePath}.mldsa65.sig`;
  if (!filePath || !keyPath) {
    die("usage: node scripts/pqc-sign.mjs sign <file> --key <private.pem> [--out <sig-file>]");
  }
  const privateKey = NodeCrypto.createPrivateKey(NodeFS.readFileSync(keyPath, "utf8"));
  if (privateKey.asymmetricKeyType !== ALGORITHM) {
    die(`expected ${ALGORITHM} private key, got ${privateKey.asymmetricKeyType}`);
  }
  const sig = NodeCrypto.sign(null, readTargetPayload(filePath), privateKey);
  NodeFS.writeFileSync(sigPath, `${sig.toString("base64")}\n`, "utf8");
  console.log(`Signed ${filePath} -> ${sigPath} (${ALGORITHM}, ${sig.length} bytes)`);
} else if (cmd === "verify") {
  const filePath = rest[0];
  const pubPath = getFlag(rest, "--pub");
  const sigPath = getFlag(rest, "--sig") || `${filePath}.mldsa65.sig`;
  if (!filePath || !pubPath) {
    die("usage: node scripts/pqc-sign.mjs verify <file> --pub <public.pem> [--sig <sig-file>]");
  }
  const publicKey = NodeCrypto.createPublicKey(NodeFS.readFileSync(pubPath, "utf8"));
  if (publicKey.asymmetricKeyType !== ALGORITHM) {
    die(`expected ${ALGORITHM} public key, got ${publicKey.asymmetricKeyType}`);
  }
  const sig = Buffer.from(NodeFS.readFileSync(sigPath, "utf8").trim(), "base64");
  const ok = NodeCrypto.verify(null, readTargetPayload(filePath), publicKey, sig);
  if (!ok) {
    die(`INVALID ${ALGORITHM} signature for ${filePath}`);
  }
  console.log(`OK: valid ${ALGORITHM} signature for ${filePath}`);
} else {
  die("commands: keygen | sign | verify");
}
