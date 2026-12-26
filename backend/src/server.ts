/**
 * Amplify Gen 3 `@aws-amplifygen3/adapter-nodejs` server entrypoint.
 * Starts listening immediately on `process.env.HOST` and `process.env.PORT`.
 */

import http from "node:http";

import { AmplifyAuthGateway } from "./amplifyAuth.js";
import { createApiRequestHandler } from "./app.js";
import { PostgresBillingRepository } from "./billingRepository.js";
import { PostgresBookingRepository } from "./bookingRepository.js";
import { PostgresClinicalRepository } from "./clinicalRepository.js";
import { PostgresConsentFamilyRepository } from "./consentFamilyRepository.js";
import { PostgresDoctorRepository } from "./doctorRepository.js";
import { PostgresFinancialsRepository } from "./financialsRepository.js";
import { PostgresInsuranceRepository } from "./insuranceRepository.js";
import { PostgresLabRepository } from "./labRepository.js";
import { PostgresLongitudinalRepository } from "./longitudinalRepository.js";
import { PostgresManagerRepository } from "./managerRepository.js";
import { PostgresMfaRepository } from "./mfaRepository.js";
import { PostgresNurseRepository } from "./nurseRepository.js";
import { PostgresOwnerRepository } from "./ownerRepository.js";
import { PostgresPharmacyInventoryRepository } from "./pharmacyInventoryRepository.js";
import { PostgresPharmacyRepository } from "./pharmacyRepository.js";
import { PostgresPlatformRepository } from "./platformRepository.js";
import { FixedWindowRateLimiter } from "./rateLimit.js";
import { PostgresReceptionRepository } from "./receptionRepository.js";
import { PostgresReportRepository } from "./reportRepository.js";
import { PostgresPatientRepository } from "./repository.js";
import { AwsS3ReportStorageGateway } from "./s3Storage.js";
import { SecurityShield } from "./securityShield.js";

const backendUrl = (process.env.AMPLIFY_BACKEND_URL ?? "").replace(/\/+$/, "");
const appUrl = (process.env.AMPLIFY_APP_URL ?? "https://namma-arogya.amplify.app").replace(
  /\/+$/,
  "",
);

const auth = new AmplifyAuthGateway();
const repo = new PostgresPatientRepository();
const doctorRepo = new PostgresDoctorRepository();
const longitudinalRepo = new PostgresLongitudinalRepository();
const clinicalRepo = new PostgresClinicalRepository();
const reportStorage = new AwsS3ReportStorageGateway();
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
const rateLimiter = new FixedWindowRateLimiter();
const enforceDoctorMfa = process.env.ENFORCE_DOCTOR_MFA === "true";
const enforcePrivilegedMfa = process.env.ENFORCE_PRIVILEGED_MFA === "true";
const requireWriteConsentOtp = process.env.REQUIRE_WRITE_CONSENT_OTP === "true";
const securityShield = new SecurityShield({
  onPersistEvent: async (ev) => {
    await platformRepo.recordSecurityEvent({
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
  enforceDoctorMfa,
  enforcePrivilegedMfa,
  requireWriteConsentOtp,
  securityShield,
  rateLimiter,
  backendHealthCheck: checkBackendHealth,
  appUrl,
});

const host = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);

const server = http.createServer((req, res) => {
  void handler(req, res);
});

server.listen(port, host, () => {
  console.log(
    JSON.stringify({
      level: "info",
      event: "namma_arogya_server_started",
      host,
      port,
    }),
  );
});
