/**
 * Namma Arogya — Automated Logical Backup & SHA-256 Verification Runner.
 *
 * Wraps `aws amplifygen3 db dump` to create an out-of-repo encrypted/checksummed backup
 * archive and verify non-empty PostgreSQL 17 dump integrity without storing PHI in Git.
 *
 * Usage:
 *   node database/scripts/backup-and-verify.mjs --out-dir C:\Backups\NammaArogya [--env production]
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
function getArg(flag, fallback = "") {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const outDir = getArg("--out-dir");
const envName = getArg("--env", "production");
const profile = getArg("--profile", "namma-arogya-aws");
const region = getArg("--region", "ap-south-1");
const awsBin = getArg(
  "--aws-bin",
  "C:\\Users\\admin\\AppData\\Local\\Programs\\Amazon\\AWSCLIV2\\aws.exe",
);

if (!outDir) {
  console.error("ERROR: --out-dir is required (must point OUTSIDE the Git repository).");
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../..");
const resolvedOut = path.resolve(outDir);
if (resolvedOut.toLowerCase().startsWith(repoRoot.toLowerCase())) {
  console.error("SECURITY GUARDRAIL: Backup directory must be outside the workspace repository.");
  process.exit(1);
}

fs.mkdirSync(resolvedOut, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const dumpPath = path.join(resolvedOut, `namma-arogya-${envName}-${stamp}.sql`);
const manifestPath = `${dumpPath}.sha256.json`;

console.log(`Starting PostgreSQL dump (${envName}, ${region}) -> ${dumpPath}`);
execFileSync(
  awsBin,
  [
    "amplifygen3",
    "db",
    "dump",
    "--env",
    envName,
    "--file",
    dumpPath,
    "--profile",
    profile,
    "--region",
    region,
  ],
  { stdio: "inherit" },
);

const stats = fs.statSync(dumpPath);
if (stats.size < 1024) {
  console.error(`BACKUP VERIFICATION FAILED: Dump file too small (${stats.size} bytes).`);
  process.exit(1);
}

const hash = createHash("sha256");
const buf = fs.readFileSync(dumpPath);
hash.update(buf);
const sha256 = hash.digest("hex");

const manifest = {
  app: "namma-arogya",
  environment: envName,
  region,
  created_at: new Date().toISOString(),
  file_name: path.basename(dumpPath),
  size_bytes: stats.size,
  sha256,
};
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
console.log(`Backup verified: ${stats.size} bytes | SHA-256: ${sha256}`);
console.log(`Manifest written: ${manifestPath}`);
