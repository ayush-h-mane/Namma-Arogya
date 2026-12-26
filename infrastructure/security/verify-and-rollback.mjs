/**
 * Namma Arogya — Automated Post-Deploy Health Verification & AWS Amplify Gen 3 Rollback.
 *
 * Runs `/api/v1/health/ready` + `backend/scripts/verify-pre-phi-gates.mjs` with retries.
 * If health or security gates fail after retries, invokes `aws amplifygen3 rollback`
 * unless `--dry-run` is passed.
 *
 * Usage:
 *   node infrastructure/security/verify-and-rollback.mjs https://namma-arogya.amplify.app [--env production] [--dry-run]
 */

import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const targetUrl = (args[0] && !args[0].startsWith("--") ? args[0] : "https://namma-arogya.amplify.app").replace(/\/+$/, "");

function getFlag(name, fallback = "") {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const envName = getFlag("--env", "production");
const region = getFlag("--region", "ap-south-1");
const profile = getFlag("--profile", "");
const dryRun = args.includes("--dry-run");
const maxRetries = Math.max(1, Number(getFlag("--retries", "3")));
const awsBin = getFlag(
  "--aws-bin",
  process.platform === "win32"
    ? "C:\\Users\\admin\\AppData\\Local\\Programs\\Amazon\\AWSCLIV2\\aws.exe"
    : "aws",
);

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function verifyTarget() {
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      const readyResp = await fetch(`${targetUrl}/api/v1/health/ready`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (readyResp.status !== 200) {
        throw new Error(`/api/v1/health/ready returned HTTP ${readyResp.status}`);
      }
      execFileSync(
        process.execPath,
        ["backend/scripts/verify-pre-phi-gates.mjs", targetUrl],
        { stdio: "inherit" },
      );
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[verify-and-rollback] Attempt ${attempt}/${maxRetries} failed: ${msg}`);
      if (attempt < maxRetries) {
        await sleep(5000);
      }
    }
  }
  return false;
}

const ok = await verifyTarget();
if (ok) {
  console.log(`[verify-and-rollback] PASSED all readiness & Pre-PHI security gates for ${targetUrl}.`);
  process.exit(0);
}

console.error(`[verify-and-rollback] CRITICAL: Post-deploy verification failed for ${targetUrl} (${envName}).`);
if (dryRun) {
  console.error("[verify-and-rollback] --dry-run enabled; skipping live `aws amplifygen3 rollback`.");
  process.exit(1);
}

const awsArgs = [
  "amplifygen3",
  "rollback",
  "-e",
  envName,
  "--yes",
  "--region",
  region,
  ...(profile ? ["--profile", profile] : []),
];
console.error(`[verify-and-rollback] Executing automated rollback: ${awsBin} ${awsArgs.join(" ")}`);
execFileSync(awsBin, awsArgs, { stdio: "inherit" });
process.exit(1);
