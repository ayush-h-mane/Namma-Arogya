/**
 * Namma Arogya Slice 6 (Track A) — HTTP smoke verifier.
 *
 * Usage:
 *   node backend/scripts/verify-pre-phi-gates.mjs https://namma-arogya.amplify.app
 *
 * Synthetic login and unauthenticated boundary checks (uses zero real PHI or secrets):
 *  1. Readiness probe (`GET /api/v1/health/ready`) returns HTTP 200 & checks ok.
 *  2. Full HTTP security headers verified on API responses (HSTS, CSP, Permissions-Policy,
 *     COOP, CORP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Cache-Control).
 *  3. Unauthenticated clinical & portal endpoints fail closed with HTTP 401.
 *  4. Invalid login returns uniform HTTP 401 with X-RateLimit-* headers.
 *  5. SPA HTML contains strict Content-Security-Policy meta tag & zero `clinicsphere` strings.
 */

const baseUrl = (process.argv[2] ?? "https://namma-arogya.amplify.app").replace(/\/+$/, "");

const REQUIRED_API_HEADERS = [
  ["strict-transport-security", "max-age="],
  ["content-security-policy", "default-src 'none'"],
  ["permissions-policy", "camera=()"],
  ["cross-origin-opener-policy", "same-origin"],
  ["cross-origin-resource-policy", "same-origin"],
  ["x-permitted-cross-domain-policies", "none"],
  ["x-frame-options", "DENY"],
  ["x-content-type-options", "nosniff"],
  ["referrer-policy", "no-referrer"],
  ["cache-control", "no-store"],
];

let failed = 0;

function record(ok, label, detail = "") {
  if (ok) {
    console.log(`PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  console.log(`Running Namma Arogya HTTP smoke checks against ${baseUrl}...\n`);

  // 1. Health readiness + API security headers
  const readyResp = await fetch(`${baseUrl}/api/v1/health/ready`);
  const readyJson = await readyResp.json().catch(() => ({}));
  record(
    readyResp.status === 200 && readyJson.status === "ready",
    "Health readiness (/api/v1/health/ready)",
    `HTTP ${readyResp.status} ${JSON.stringify(readyJson)}`,
  );

  for (const [header, expectedSubstr] of REQUIRED_API_HEADERS) {
    const val = readyResp.headers.get(header) ?? "";
    record(
      val.toLowerCase().includes(expectedSubstr.toLowerCase()),
      `API header ${header}`,
      val || "(missing)",
    );
  }

  // 2. Unauthenticated protected endpoints fail closed (401)
  for (const path of [
    "/api/v1/portal/profile",
    "/api/v1/portal/records",
    "/api/v1/auth/mfa/status",
    "/api/v1/clinics/indiranagar-general/doctor/workspace",
  ]) {
    const resp = await fetch(`${baseUrl}${path}`);
    record(resp.status === 401, `Unauthenticated ${path} returns 401`, `HTTP ${resp.status}`);
  }

  // 3. Invalid login returns uniform 401 + rate-limit headers
  const badLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "nonexistent.prephi.probe@nammaarogya.example.com",
      password: "WrongPassword12345!",
      portal_role: "doctor",
    }),
  });
  record(
    badLogin.status === 401 && Boolean(badLogin.headers.get("x-ratelimit-limit")),
    "Uniform 401 + X-RateLimit headers on invalid login",
    `HTTP ${badLogin.status}, limit=${badLogin.headers.get("x-ratelimit-limit")}`,
  );

  // 4. SPA HTML contains CSP & zero legacy ClinicSphere references
  const htmlResp = await fetch(`${baseUrl}/`);
  const html = await htmlResp.text();
  record(
    htmlResp.status === 200 && html.includes("Content-Security-Policy"),
    "SPA index.html includes Content-Security-Policy",
    `HTTP ${htmlResp.status}`,
  );
  record(
    !/clinicsphere/i.test(html),
    "SPA index.html has zero legacy ClinicSphere references",
  );

  console.log(`\nSummary: ${failed === 0 ? "HTTP SMOKE CHECKS PASSED (MFA enforcement, recovery and privacy review excluded)" : `${failed} CHECK(S) FAILED`}`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
