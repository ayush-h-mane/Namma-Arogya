/**
 * Amplify Gen 3 `@aws-amplifygen3/adapter-nodejs` server entrypoint.
 * Starts listening immediately on `process.env.HOST` and `process.env.PORT`.
 */

import http from "node:http";

import { AmplifyAuthGateway } from "./amplifyAuth.js";
import { createApiRequestHandler } from "./app.js";
import { PostgresBillingRepository } from "./billingRepository.js";
import { PostgresBookingRepository } from "./bookingRepository.js";
import { CircuitBreakerRegistry } from "./circuitBreaker.js";
import { PostgresClinicalRepository } from "./clinicalRepository.js";
import { PostgresConsentFamilyRepository } from "./consentFamilyRepository.js";
import { PostgresDoctorRepository } from "./doctorRepository.js";
import { PostgresFinancialsRepository } from "./financialsRepository.js";
import { PostgresIdempotencyStore } from "./idempotency.js";
import { PostgresInsuranceRepository } from "./insuranceRepository.js";
import { BackgroundJobQueue } from "./jobQueue.js";
import { PostgresLabRepository } from "./labRepository.js";
import { logInfo } from "./logger.js";
import { PostgresLongitudinalRepository } from "./longitudinalRepository.js";
import { PostgresManagerRepository } from "./managerRepository.js";
import { PostgresMfaRepository } from "./mfaRepository.js";
import { PostgresNurseRepository } from "./nurseRepository.js";
import { PostgresOwnerRepository } from "./ownerRepository.js";
import { PostgresPharmacyInventoryRepository } from "./pharmacyInventoryRepository.js";
import { PostgresPharmacyRepository } from "./pharmacyRepository.js";
import { PostgresPlatformRepository } from "./platformRepository.js";
import { PostgresProfileAvatarRepository } from "./profileAvatarRepository.js";
import { FixedWindowRateLimiter } from "./rateLimit.js";
import { PostgresReceptionRepository } from "./receptionRepository.js";
import { StatelessCache } from "./redisCache.js";
import { PostgresReportRepository } from "./reportRepository.js";
import { getSharedPool, PostgresPatientRepository } from "./repository.js";
import { AwsS3ReportStorageGateway } from "./s3Storage.js";
import { SecurityShield } from "./securityShield.js";
import { LatencyHistogram } from "./telemetry.js";

const backendUrl = (process.env.AMPLIFY_BACKEND_URL ?? "").replace(/\/+$/, "");
const appUrl = (process.env.AMPLIFY_APP_URL ?? "https://namma-arogya.amplify.app").replace(
  /\/+$/,
  "",
);

const circuitBreakers = new CircuitBreakerRegistry();
const cache = new StatelessCache({ registry: circuitBreakers });
const idempotencyStore = new PostgresIdempotencyStore(getSharedPool);
const jobQueue = new BackgroundJobQueue({ poolProvider: getSharedPool });
const latencyHistogram = new LatencyHistogram();

const auth = new AmplifyAuthGateway({ breakerRegistry: circuitBreakers });
const repo = new PostgresPatientRepository();
const doctorRepo = new PostgresDoctorRepository();
const longitudinalRepo = new PostgresLongitudinalRepository();
const clinicalRepo = new PostgresClinicalRepository();
const reportStorage = new AwsS3ReportStorageGateway({ breakerRegistry: circuitBreakers });
const reportRepo = new PostgresReportRepository(reportStorage);
const bookingRepo = new PostgresBookingRepository();
const ownerRepo = new PostgresOwnerRepository();
const nurseRepo = new PostgresNurseRepository();
const pharmacyRepo = new PostgresPharmacyRepository();
const receptionRepo = new PostgresReceptionRepository();
const labRepo = new PostgresLabRepository(reportStorage);
const billingRepo = new PostgresBillingRepository();
const consentFamilyRepo = new PostgresConsentFamilyRepository();
const managerRepo = new PostgresManagerRepository();
const pharmacyInventoryRepo = new PostgresPharmacyInventoryRepository();
const financialsRepo = new PostgresFinancialsRepository();
const platformRepo = new PostgresPlatformRepository();
const insuranceRepo = new PostgresInsuranceRepository();
const mfaRepo = new PostgresMfaRepository();
const profileAvatarRepo = new PostgresProfileAvatarRepository();
const rateLimiter = new FixedWindowRateLimiter();
const enforceDoctorMfa = process.env.ENFORCE_DOCTOR_MFA === "true";
const enforcePrivilegedMfa = process.env.ENFORCE_PRIVILEGED_MFA === "true";
const requireWriteConsentOtp = process.env.REQUIRE_WRITE_CONSENT_OTP === "true";
const securityShield = new SecurityShield({
  onPersistEvent: async (ev) => {
    await jobQueue.enqueue("siem.persist_security_event", {
      eventType: ev.eventType,
      severity: ev.severity,
      actorUserId: ev.actorUserId ?? null,
      clinicId: ev.clinicId ?? null,
      clientIp: ev.clientIp,
      requestId: ev.requestId,
      details: ev.details,
    });
  },
});

jobQueue.registerHandler("siem.persist_security_event", async (payload) => {
  await platformRepo.recordSecurityEvent({
    eventType: String(payload.eventType),
    severity: payload.severity as "low" | "medium" | "high" | "critical",
    actorUserId: (payload.actorUserId as string | null) ?? null,
    clinicId: (payload.clinicId as string | null) ?? null,
    clientIp: String(payload.clientIp ?? "unknown"),
    requestId: String(payload.requestId ?? ""),
    details: (payload.details as Record<string, unknown>) ?? {},
  });
});

async function checkBackendHealth(): Promise<boolean> {
  if (!backendUrl) return false;
  try {
    const resp = await fetch(`${backendUrl}/health`, { method: "GET" });
    return resp.ok;
  } catch {
    return false;
  }
}

const handler = createApiRequestHandler({
  auth,
  repo,
  doctorRepo,
  longitudinalRepo,
  clinicalRepo,
  reportRepo,
  bookingRepo,
  ownerRepo,
  nurseRepo,
  pharmacyRepo,
  receptionRepo,
  labRepo,
  billingRepo,
  consentFamilyRepo,
  managerRepo,
  pharmacyInventoryRepo,
  financialsRepo,
  platformRepo,
  insuranceRepo,
  mfaRepo,
  profileAvatarRepo,
  enforceDoctorMfa,
  enforcePrivilegedMfa,
  requireWriteConsentOtp,
  securityShield,
  cache,
  idempotencyStore,
  jobQueue,
  latencyHistogram,
  circuitBreakers,
  rateLimiter,
  backendHealthCheck: checkBackendHealth,
  appUrl,
});

const host = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);

const server = http.createServer((req, res) => {
  void handler(req, res);
});
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;

const shutdown = () => {
  logInfo("namma_arogya_server_shutting_down", { host, port });
  server.close(() => {
    process.exit(0);
  });
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

server.listen(port, host, () => {
  logInfo("namma_arogya_server_started", {
    host,
    port,
    cache_mode: cache.getStats().mode,
  });
});
