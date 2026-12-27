/**
 * Typed FastAPI HTTP Client (ADR-05 & ADR-08).
 *
 * - Communicates exclusively with FastAPI (`VITE_API_BASE_URL`), NEVER Supabase directly.
 * - Uses `credentials: 'include'` for `HttpOnly; SameSite=Strict` refresh cookies.
 * - Reads Access JWT strictly from RAM (`authMemory`).
 * - Parses RFC 7807 Problem Details and triggers security invalidation on 401/403 revocations.
 */

import { getAccessToken, getSessionBindingToken, subscribeAuthMemory } from "./authMemory";
import type { SecurityEventType } from "./securityChannel";

export interface ProblemDetails {
  type?: string;
  code: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  request_id?: string | null;
  active_clinic_id?: string;
  active_clinic_slug?: string;
  active_clinic_name?: string;
  expires_at?: string;
}

export class ApiProblemError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail: string;
  readonly requestId: string | null;
  readonly activeClinicId?: string;
  readonly activeClinicSlug?: string;
  readonly activeClinicName?: string;
  readonly expiresAt?: string;

  constructor(problem: ProblemDetails) {
    super(problem.detail || problem.title);
    this.name = "ApiProblemError";
    this.status = problem.status;
    this.code = problem.code;
    this.title = problem.title;
    this.detail = problem.detail;
    this.requestId = problem.request_id ?? null;
    this.activeClinicId = problem.active_clinic_id;
    this.activeClinicSlug = problem.active_clinic_slug;
    this.activeClinicName = problem.active_clinic_name;
    this.expiresAt = problem.expires_at;
  }
}

export type PortalRole =
  | "patient"
  | "doctor"
  | "owner"
  | "nurse"
  | "pharmacist"
  | "receptionist"
  | "lab_technician"
  | "manager"
  | "platform_admin"
  | "insurer";

export interface AuthTokenResponse {
  session_active?: boolean;
  access_token: string | null;
  session_binding_token: string | null;
  token_type: string;
  expires_in: number | null;
  aal: "aal1" | "aal2";
  mfa_required: boolean;
  mfa_enrollment_required?: boolean;
  portal_role?: PortalRole | null;
  active_clinic_id: string | null;
  active_clinic_session_version: number;
  active_clinic_slug?: string | null;
  newly_enrolled?: boolean;
  used_recovery_code?: boolean;
  recovery_codes?: string[];
  remaining_recovery_codes?: number;
}

export interface ActiveClinicSwitchResponse {
  access_token: string;
  session_binding_token: string;
  token_type: string;
  expires_in: number;
  aal: "aal1" | "aal2";
  active_clinic_id: string;
  active_clinic_session_version: number;
  active_clinic_switched_at: string | null;
  switched: boolean;
  other_sessions_revoked: boolean;
}

export interface UserClinicMembership {
  membership_id: string;
  clinic_id: string;
  clinic_slug: string;
  clinic_code: string;
  clinic_name: string;
  clinic_status: string;
  membership_status: string;
  auth_version: number;
  roles: string[];
  permissions: string[];
}

export interface DoctorProfile {
  user_id: string;
  full_name: string;
  registration_number: string;
  discipline: "medical" | "dental";
  specialty: string;
  verification_status: "pending" | "verified" | "suspended";
}

export interface DoctorClinicMembership {
  membership_id: string;
  clinic_id: string;
  clinic_slug: string;
  clinic_code: string;
  clinic_name: string;
  city: string;
  state: string;
  clinic_status: string;
  membership_status: string;
  role_code: string;
}

export interface DoctorActiveClinicSession {
  clinic_id: string;
  clinic_slug: string;
  clinic_code: string;
  clinic_name: string;
  city: string;
  state: string;
  session_version: number;
  acquired_at: string;
  last_seen_at: string;
  expires_at: string;
}

export interface DoctorWorkspaceResponse {
  doctor: DoctorProfile;
  active_session: DoctorActiveClinicSession;
  single_active_clinic_enforced: boolean;
}

export interface DoctorPatientHeader {
  patient_id: string;
  namma_arogya_id: string;
  full_name: string;
  contact_number: string;
  permanent_address: string;
  preferred_locale: "en" | "kn";
  status: string;
  grant_id: string;
  grant_source: string;
  grant_expires_at: string;
}

export interface ClinicalAddendum {
  id: string;
  target_type: "encounter" | "prescription" | "history_entry";
  target_id: string;
  encounter_id: string | null;
  patient_id: string;
  authoring_clinic_id: string;
  authoring_clinic_name: string;
  authoring_doctor_user_id: string;
  authoring_doctor_name: string;
  reason: string;
  correction_text: string;
  created_at: string;
}

export interface PrescriptionItem {
  id: string;
  medicine_name: string;
  dosage: string;
  frequency: string;
  duration: string;
  instructions: string;
  sort_order: number;
}

export interface ClinicalPrescription {
  id: string;
  encounter_id: string;
  patient_id: string;
  authoring_clinic_id: string;
  authoring_clinic_name: string;
  authoring_clinic_city: string;
  authoring_doctor_user_id: string;
  authoring_doctor_name: string;
  authoring_doctor_specialty: string;
  notes: string;
  status: "draft" | "finalized" | "amended";
  finalized_at: string | null;
  created_at: string;
  items: PrescriptionItem[];
  addenda: ClinicalAddendum[];
  dispense_logs?: PrescriptionDispenseLog[];
  amendable_by_current_doctor: boolean;
}

export interface ClinicalEncounter {
  id: string;
  patient_id: string;
  authoring_clinic_id: string;
  authoring_clinic_name: string;
  authoring_clinic_city: string;
  authoring_doctor_user_id: string;
  authoring_doctor_name: string;
  authoring_doctor_registration_number: string;
  authoring_doctor_specialty: string;
  discipline: "medical" | "dental";
  encounter_date: string;
  chief_complaint: string;
  examination_analysis: string;
  private_clinical_notes?: string | null;
  status: "draft" | "finalized" | "amended";
  finalized_at: string | null;
  created_at: string;
  updated_at: string;
  editable_by_current_doctor: boolean;
  amendable_by_current_doctor: boolean;
  prescriptions: ClinicalPrescription[];
  addenda: ClinicalAddendum[];
}

export interface ClinicalHistoryEntry {
  id: string;
  patient_id: string;
  authoring_clinic_id: string;
  authoring_clinic_name: string;
  authoring_clinic_city: string;
  authoring_doctor_user_id: string;
  authoring_doctor_name: string;
  encounter_id: string | null;
  category: "allergy" | "medical_condition" | "dental_history" | "surgery";
  title: string;
  clinical_status: "active" | "resolved" | "completed";
  recorded_date: string;
  details: string;
  created_at: string;
  addenda: ClinicalAddendum[];
  amendable_by_current_doctor: boolean;
}

export interface ClinicalAppointment {
  id: string;
  patient_id: string;
  clinic_id: string;
  clinic_name: string;
  clinic_city: string;
  doctor_user_id: string;
  doctor_name: string;
  doctor_specialty: string;
  encounter_id: string | null;
  scheduled_start_at: string;
  scheduled_end_at: string;
  visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
  status: "scheduled" | "checked_in" | "completed" | "cancelled" | "no_show";
  queue_token?: string | null;
  checked_in_at?: string | null;
  notes: string;
  created_at: string;
}

export interface DirectoryDoctor {
  doctor_user_id: string;
  full_name: string;
  registration_number: string;
  discipline: "medical" | "dental";
  specialty: string;
}

export interface DirectoryClinic {
  clinic_id: string;
  clinic_slug: string;
  clinic_code: string;
  clinic_name: string;
  city: string;
  state: string;
  doctors: DirectoryDoctor[];
}

export interface DoctorQueueAppointment extends ClinicalAppointment {
  patient_name: string;
  patient_namma_arogya_id: string;
  booked_by_role: "doctor" | "patient" | "receptionist";
  cancellation_reason: string | null;
  queue_token?: string | null;
  checked_in_at?: string | null;
}

export interface RecentEncounterHeadline {
  encounter_id: string;
  encounter_date: string;
  discipline: "medical" | "dental";
  clinic_name: string;
  doctor_name: string;
  chief_complaint: string;
  status: "finalized" | "amended";
}

export interface LongitudinalSummary {
  generated_mode: "deterministic_structured_rollup";
  active_allergies: string[];
  ongoing_conditions: string[];
  recent_surgeries: string[];
  recent_surgeries_count: number;
  active_prescriptions_count: number;
  total_finalized_encounters: number;
  last_encounter_at: string | null;
  recent_encounter_headlines: RecentEncounterHeadline[];
}

export type AllowedReportMime =
  | "application/pdf"
  | "image/jpeg"
  | "image/png"
  | "image/webp";

export interface ClinicalReport {
  id: string;
  encounter_id: string;
  patient_id: string;
  authoring_clinic_id: string;
  authoring_clinic_name: string;
  authoring_clinic_city: string;
  authoring_doctor_user_id: string;
  authoring_doctor_name: string;
  title: string;
  report_category: "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
  original_filename: string;
  declared_mime: AllowedReportMime;
  verified_mime: AllowedReportMime | null;
  size_bytes: number;
  sha256_hex: string | null;
  upload_status: "pending" | "verified" | "rejected" | "retracted";
  magic_bytes_verified: boolean;
  verified_at: string | null;
  retracted_at: string | null;
  retraction_reason: string | null;
  created_at: string;
  retractable_by_current_doctor: boolean;
}

export interface ReportUploadInitResponse {
  report: ClinicalReport;
  upload_url: string;
  upload_method: "PUT";
  required_content_type: AllowedReportMime;
  expires_in_seconds: number;
}

export interface ReportDownloadUrlResponse {
  report_id: string;
  filename: string;
  content_type: AllowedReportMime;
  download_url: string;
  expires_in_seconds: number;
}

export interface DoctorLongitudinalRecord {
  patient: DoctorPatientHeader;
  viewing_clinic_id: string;
  viewing_doctor_user_id: string;
  cross_provider_read_only_for_other_clinics: boolean;
  summary: LongitudinalSummary;
  history_entries: ClinicalHistoryEntry[];
  surgeries: ClinicalHistoryEntry[];
  encounters: ClinicalEncounter[];
  prescriptions: ClinicalPrescription[];
  reports: ClinicalReport[];
  appointments: ClinicalAppointment[];
}

export interface PatientPortalRecords {
  patient_id: string;
  namma_arogya_id: string;
  clinical_records_read_only: true;
  summary: LongitudinalSummary;
  history_entries: ClinicalHistoryEntry[];
  surgeries: ClinicalHistoryEntry[];
  encounters: ClinicalEncounter[];
  prescriptions: ClinicalPrescription[];
  reports?: ClinicalReport[];
  appointments: ClinicalAppointment[];
}

export interface PatientAccessLogEntry {
  audit_id: string;
  occurred_at: string;
  action: string;
  outcome: string;
  doctor_name: string | null;
  doctor_registration_number: string | null;
  doctor_specialty: string | null;
  clinic_name: string | null;
  clinic_city: string | null;
}

export interface PatientActiveGrant {
  grant_id: string;
  clinic_id: string;
  clinic_name: string;
  clinic_city: string;
  doctor_name: string;
  doctor_registration_number: string;
  doctor_specialty: string;
  grant_source: string;
  granted_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export interface PatientAccessTransparency {
  patient_id: string;
  active_grants: PatientActiveGrant[];
  access_logs: PatientAccessLogEntry[];
}

export interface AuthMeResponse {
  user_id: string;
  email: string;
  status: string;
  is_platform_admin: boolean;
  aal: "aal1" | "aal2";
  mfa_enforced_by_role: boolean;
  mfa_required: boolean;
  idle_timeout_minutes: number;
  profile: {
    full_name: string;
    preferred_locale: "en" | "kn";
    timezone: string;
    avatar_storage_path: string | null;
  };
  clinic_context: {
    active_clinic_id: string | null;
    active_clinic_session_version: number;
    active_clinic_switched_at: string | null;
  };
  memberships: UserClinicMembership[];
  is_verified_doctor?: boolean;
  is_clinic_owner?: boolean;
  owner_profile?: ClinicOwnerProfile | null;
  portal_role?: PortalRole | null;
  doctor_profile?: DoctorProfile | null;
  doctor_memberships?: DoctorClinicMembership[];
  doctor_active_session?: DoctorActiveClinicSession | null;
}

export interface ClinicProfileResponse {
  id: string;
  slug: string;
  clinic_code: string;
  name: string;
  legal_name: string | null;
  city: string;
  state: string;
  timezone: string;
  default_locale: "en" | "kn";
  status: string;
  dpa_accepted_at: string | null;
  dpa_version: string | null;
}

export interface ClinicMemberResponse {
  membership_id: string;
  clinic_id: string;
  user_id: string;
  email: string;
  full_name: string;
  status: "active" | "suspended" | "revoked";
  auth_version: number;
  access_revoked_at: string | null;
  joined_at: string;
  suspended_at: string | null;
  suspension_reason: string | null;
  roles: string[];
}

export interface ClinicMembersListResponse {
  clinic_id: string;
  items: ClinicMemberResponse[];
}

export interface HealthReadyResponse {
  status: string;
  checks: {
    database: string;
    rate_limiter: string;
  };
}

export interface PatientConsentSummary {
  consent_type: string;
  consent_version: string;
  accepted: boolean;
  accepted_at: string;
}

export type BloodGroup = "A+" | "A-" | "B+" | "B-" | "AB+" | "AB-" | "O+" | "O-";

export interface PatientProfileResponse {
  patient_id: string;
  user_id: string;
  namma_arogya_id: string;
  full_name: string;
  email: string;
  contact_number: string;
  permanent_address: string;
  preferred_locale: "en" | "kn";
  blood_group?: BloodGroup | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  known_allergies_summary?: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  clinical_records_read_only: boolean;
  consents: PatientConsentSummary[];
}

export interface PatientRegisterPayload {
  full_name: string;
  email: string;
  contact_number: string;
  permanent_address: string;
  password: string;
  preferred_locale: "en" | "kn";
  dpdp_consent_accepted: true;
  consent_version?: string;
}

export interface PatientRegisterResponse {
  session_active: boolean;
  email_verification_required: boolean;
  access_token: string | null;
  session_binding_token: string | null;
  token_type: string;
  expires_in: number | null;
  aal: "aal1" | "aal2" | null;
  active_clinic_id: string | null;
  active_clinic_session_version: number;
  patient: PatientProfileResponse;
  message: string;
}

export interface UpdatePatientProfilePayload {
  full_name?: string;
  contact_number?: string;
  permanent_address?: string;
  preferred_locale?: "en" | "kn";
  blood_group?: BloodGroup | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  known_allergies_summary?: string | null;
}

let onSecurityTrigger: ((event: SecurityEventType) => void) | null = null;

export function registerApiSecurityHook(
  handler: (event: SecurityEventType) => void,
): void {
  onSecurityTrigger = handler;
}

export function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL as string | undefined;
  return (configured ?? "").replace(/\/+$/, "");
}

function makeRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-000000000000";
}

export function createIdempotencyKey(): string {
  return makeRequestId();
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  skipAuthHeader?: boolean;
  headers?: Record<string, string>;
}

// Never persist drafts or replay writes on reconnect. Only an explicit retry of
// the same payload in this session may reuse a server-supported request key.
const pendingWrites = new Map<string, Promise<unknown>>();
const retryKeys = new Map<string, { key: string; timer: ReturnType<typeof setTimeout> }>();
function forgetRetry(signature: string) {
  clearTimeout(retryKeys.get(signature)?.timer);
  retryKeys.delete(signature);
}

function rememberRetry(signature: string, key: string) {
  forgetRetry(signature);
  const timer = setTimeout(() => retryKeys.delete(signature), 15 * 60_000);
  retryKeys.set(signature, { key, timer });
}

let writeSession = 0;
subscribeAuthMemory(() => {
  writeSession++;
  pendingWrites.clear();
  retryKeys.forEach((_, signature) => forgetRetry(signature));
});

export function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  if (method === "GET") return sendRequest<T>(path, options);
  if (navigator.onLine === false) {
    return Promise.reject(new ApiProblemError({
      status: 0, code: "OFFLINE", title: "Offline",
      detail: "Not sent. Keep this tab open and try again when you are online.",
    }));
  }

  const signature = JSON.stringify([method, path, options.body]);
  const pending = pendingWrites.get(signature);
  if (pending) return pending as Promise<T>;
  const request = writeOnce<T>(path, options, signature);
  pendingWrites.set(signature, request);
  const clear = () => {
    if (pendingWrites.get(signature) === request) pendingWrites.delete(signature);
  };
  void request.then(clear, clear);
  return request;
}

async function writeOnce<T>(path: string, options: RequestOptions, signature: string): Promise<T> {
  const key = options.headers?.["Idempotency-Key"];
  const previous = retryKeys.get(signature)?.key;
  if (key && previous) {
    options = { ...options, headers: { ...options.headers, "Idempotency-Key": previous } };
  }
  const session = writeSession;
  try {
    const result = await sendRequest<T>(path, options);
    if (session === writeSession) forgetRetry(signature);
    return result;
  } catch (error) {
    if (key && session === writeSession) {
      if (error instanceof ApiProblemError && error.status < 500 && error.code !== "WRITE_IN_PROGRESS") {
        forgetRetry(signature);
      } else {
        rememberRetry(signature, previous ?? key);
      }
    }
    if (error instanceof TypeError || error instanceof SyntaxError) {
      throw new ApiProblemError({
        status: 0, code: "WRITE_UNCONFIRMED", title: "Save status unknown",
        detail: "The connection was interrupted. Check whether the change was saved before retrying.",
      });
    }
    throw error;
  }
}

async function sendRequest<T>(path: string, options: RequestOptions): Promise<T> {
  const { method = "GET", body, signal, skipAuthHeader = false, headers: customHeaders } = options;
  const headers: Record<string, string> = {
    Accept: "application/json, application/problem+json",
    "X-Request-Id": makeRequestId(),
    ...(customHeaders ?? {}),
  };

  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  if (!skipAuthHeader) {
    const token = getAccessToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    const binding = getSessionBindingToken();
    if (binding) {
      headers["X-Clinic-Session"] = binding;
    }
  }

  const resp = await fetch(`${getApiBaseUrl()}${path}`, {
    method,
    credentials: "include",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  if (!resp.ok) {
    let parsed: ProblemDetails = {
      code: `HTTP_${resp.status}`,
      title: "Request failed",
      status: resp.status,
      detail: resp.statusText || "Request could not be completed.",
    };
    try {
      const json = (await resp.json()) as Partial<ProblemDetails>;
      parsed = {
        code: json.code || parsed.code,
        title: json.title || parsed.title,
        status: json.status || resp.status,
        detail: json.detail || parsed.detail,
        request_id: json.request_id ?? resp.headers.get("X-Request-Id"),
        active_clinic_id: json.active_clinic_id,
        active_clinic_slug: json.active_clinic_slug,
        active_clinic_name: json.active_clinic_name,
        expires_at: json.expires_at,
      };
    } catch {
      // Non-JSON upstream error fallback
    }

    if (onSecurityTrigger) {
      if (
        parsed.code === "SESSION_REVOKED" ||
        parsed.code === "MISSING_SESSION_BINDING" ||
        parsed.code === "INVALID_SESSION_BINDING" ||
        parsed.code === "SESSION_BINDING_MISMATCH" ||
        parsed.code === "SESSION_BINDING_EXPIRED"
      ) {
        onSecurityTrigger("SESSION_REVOKED");
      } else if (
        parsed.code === "SESSION_SUPERSEDED_BY_CLINIC_SWITCH" ||
        parsed.code === "ACTIVE_CLINIC_MISMATCH" ||
        parsed.code === "CONCURRENT_CLINIC_SWITCH"
      ) {
        onSecurityTrigger("CLINIC_SWITCH");
      } else if (parsed.code === "CLINIC_MEMBERSHIP_REQUIRED") {
        onSecurityTrigger("MEMBERSHIP_REVOKED");
      }
    }

    throw new ApiProblemError(parsed);
  }

  return (await resp.json()) as T;
}

export const authApi = {
  healthReady: (signal?: AbortSignal) =>
    apiRequest<HealthReadyResponse>("/api/v1/health/ready", { signal, skipAuthHeader: true }),

  login: (email: string, password: string, portalRole?: PortalRole) =>
    apiRequest<AuthTokenResponse>("/api/v1/auth/login", {
      method: "POST",
      body: {
        email,
        password,
        ...(portalRole ? { portal_role: portalRole } : {}),
      },
      skipAuthHeader: true,
    }),

  refresh: () =>
    apiRequest<AuthTokenResponse>("/api/v1/auth/refresh", {
      method: "POST",
      skipAuthHeader: true,
    }),

  forgotPassword: (email: string) =>
    apiRequest<{ status: string; message: string }>("/api/v1/auth/password/forgot", {
      method: "POST",
      body: { email },
      skipAuthHeader: true,
    }),

  resetPassword: (token_hash: string, new_password: string) =>
    apiRequest<{ status: string; message: string }>("/api/v1/auth/password/reset", {
      method: "POST",
      body: { token_hash, new_password },
      skipAuthHeader: true,
    }),

  mfaStatus: (signal?: AbortSignal) =>
    apiRequest<{
      aal: "aal1" | "aal2";
      mfa_enforced_by_role: boolean;
      mfa_required: boolean;
      enrollment_required?: boolean;
      remaining_recovery_codes?: number;
      factors: Array<{ id: string; factor_type: string; status: string; friendly_name?: string }>;
    }>("/api/v1/auth/mfa/status", { signal }),

  mfaEnroll: (friendly_name?: string) =>
    apiRequest<{
      factor_id: string;
      friendly_name: string;
      secret_base32: string;
      otpauth_uri: string;
    }>("/api/v1/auth/mfa/enroll", {
      method: "POST",
      body: friendly_name ? { friendly_name } : {},
    }),

  mfaChallenge: (factor_id: string) =>
    apiRequest<{ challenge_id: string; expires_at: number }>("/api/v1/auth/mfa/challenge", {
      method: "POST",
      body: { factor_id },
    }),

  mfaVerify: (factor_id: string | undefined, challenge_id: string | undefined, code: string) =>
    apiRequest<AuthTokenResponse>("/api/v1/auth/mfa/verify", {
      method: "POST",
      body: {
        ...(factor_id ? { factor_id } : {}),
        ...(challenge_id ? { challenge_id } : {}),
        code,
      },
    }),

  me: (signal?: AbortSignal) => apiRequest<AuthMeResponse>("/api/v1/auth/me", { signal }),

  switchActiveClinic: (clinic_id: string) =>
    apiRequest<ActiveClinicSwitchResponse>("/api/v1/auth/active-clinic", {
      method: "POST",
      body: { clinic_id },
    }),

  logout: () =>
    apiRequest<{ status: string; message: string }>("/api/v1/auth/logout", {
      method: "POST",
    }),

  logoutAll: () =>
    apiRequest<{ status: string; message: string }>("/api/v1/auth/logout-all", {
      method: "POST",
    }),
};

export const clinicApi = {
  getProfile: (clinicId: string, signal?: AbortSignal) =>
    apiRequest<ClinicProfileResponse>(`/api/v1/clinics/${clinicId}/profile`, { signal }),

  listMembers: (clinicId: string, signal?: AbortSignal) =>
    apiRequest<ClinicMembersListResponse>(`/api/v1/clinics/${clinicId}/members`, { signal }),

  updateMember: (
    clinicId: string,
    membershipId: string,
    payload: {
      status?: "active" | "suspended" | "revoked";
      role_codes?: string[];
      suspension_reason?: string;
    },
  ) =>
    apiRequest<ClinicMemberResponse>(
      `/api/v1/clinics/${clinicId}/members/${membershipId}`,
      { method: "PATCH", body: payload },
    ),
};

export const patientApi = {
  register: (payload: PatientRegisterPayload) =>
    apiRequest<PatientRegisterResponse>("/api/v1/auth/patient/register", {
      method: "POST",
      body: payload,
      skipAuthHeader: true,
    }),
};

export const portalApi = {
  getProfile: (signal?: AbortSignal) =>
    apiRequest<PatientProfileResponse>("/api/v1/portal/profile", { signal }),

  updateProfile: (payload: UpdatePatientProfilePayload) =>
    apiRequest<PatientProfileResponse>("/api/v1/portal/profile", {
      method: "PATCH",
      body: payload,
    }),

  getAccessLogs: (signal?: AbortSignal) =>
    apiRequest<PatientAccessTransparency>("/api/v1/portal/access-logs", { signal }),

  getRecords: (signal?: AbortSignal) =>
    apiRequest<PatientPortalRecords>("/api/v1/portal/records", { signal }),

  revokeAccessGrant: (grantId: string) =>
    apiRequest<{ revoked: boolean; grant_id: string }>(
      `/api/v1/portal/access-grants/${encodeURIComponent(grantId)}/revoke`,
      { method: "POST" },
    ),

  getReportDownloadUrl: (reportId: string) =>
    apiRequest<ReportDownloadUrlResponse>(
      `/api/v1/portal/reports/${encodeURIComponent(reportId)}/download-url`,
      { method: "POST" },
    ),

  listClinics: (signal?: AbortSignal) =>
    apiRequest<{ items: DirectoryClinic[] }>("/api/v1/portal/clinics", { signal }),

  bookAppointment: (payload: {
    clinic_id: string;
    doctor_user_id: string;
    scheduled_start_at: string;
    scheduled_end_at: string;
    visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
  }) =>
    apiRequest<ClinicalAppointment>("/api/v1/portal/appointments", {
      method: "POST",
      body: payload,
      headers: { "Idempotency-Key": createIdempotencyKey() },
    }),

  cancelAppointment: (appointmentId: string, reason?: string) =>
    apiRequest<ClinicalAppointment>(
      `/api/v1/portal/appointments/${encodeURIComponent(appointmentId)}/cancel`,
      { method: "POST", body: reason ? { reason } : {} },
    ),

  listBills: (signal?: AbortSignal) =>
    apiRequest<{ items: ClinicBill[]; billing_read_only: true }>("/api/v1/portal/bills", {
      signal,
    }),
};

export interface ClinicOwnerProfile {
  user_id: string;
  full_name: string;
  contact_phone: string;
  status: "active" | "suspended";
}

export interface OwnedFacility {
  clinic_id: string;
  slug: string;
  clinic_code: string;
  name: string;
  facility_type: "clinic" | "hospital" | "dental_clinic" | "diagnostic_center";
  license_number: string | null;
  city: string;
  state: string;
  address_line: string;
  contact_phone: string;
  status: string;
  active_doctors_count: number;
  active_staff_count: number;
  created_at: string;
}

export interface FacilityRosterMember {
  membership_id: string;
  clinic_id: string;
  user_id: string;
  full_name: string;
  role_code: string;
  status: "active" | "suspended" | "revoked";
  registration_or_license: string | null;
  discipline: string | null;
  specialty: string | null;
  joined_at: string;
}

export const ownerApi = {
  register: (payload: {
    owner_full_name: string;
    email: string;
    contact_phone: string;
    password: string;
    facility_name: string;
    facility_type: "clinic" | "hospital" | "dental_clinic" | "diagnostic_center";
    license_number: string;
    city: string;
    state: string;
    address_line: string;
    facility_phone: string;
  }) =>
    apiRequest<{
      session_active: boolean;
      email_verification_required: boolean;
      owner: ClinicOwnerProfile;
      facility: OwnedFacility;
      message: string;
    }>("/api/v1/auth/owner/register", {
      method: "POST",
      body: payload,
      skipAuthHeader: true,
    }),

  listFacilities: (signal?: AbortSignal) =>
    apiRequest<{ owner: ClinicOwnerProfile; items: OwnedFacility[] }>("/api/v1/owner/facilities", {
      signal,
    }),

  createFacility: (payload: {
    facility_name: string;
    facility_type: "clinic" | "hospital" | "dental_clinic" | "diagnostic_center";
    license_number: string;
    city: string;
    state: string;
    address_line: string;
    facility_phone: string;
  }) =>
    apiRequest<OwnedFacility>("/api/v1/owner/facilities", {
      method: "POST",
      body: payload,
    }),

  listStaff: (clinicId: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string; items: FacilityRosterMember[] }>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/staff`,
      { signal },
    ),

  onboardDoctor: (
    clinicId: string,
    payload: {
      full_name: string;
      email: string;
      initial_password: string;
      registration_number: string;
      discipline: "medical" | "dental";
      specialty: string;
    },
  ) =>
    apiRequest<FacilityRosterMember>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/doctors`,
      { method: "POST", body: payload },
    ),

  onboardStaff: (
    clinicId: string,
    payload: {
      full_name: string;
      email: string;
      initial_password: string;
      staff_role: "nurse" | "pharmacist" | "clinic_admin" | "receptionist" | "lab_technician";
      license_number?: string;
    },
  ) =>
    apiRequest<FacilityRosterMember>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/staff`,
      { method: "POST", body: payload },
    ),

  updateMemberStatus: (
    clinicId: string,
    membershipId: string,
    status: "active" | "suspended" | "revoked",
  ) =>
    apiRequest<FacilityRosterMember>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/members/${encodeURIComponent(membershipId)}`,
      { method: "PATCH", body: { status } },
    ),

  listFacilityBills: (clinicId: string, signal?: AbortSignal) =>
    apiRequest<{ bills: ClinicBill[]; summary: ClinicRevenueSummary }>(
      `/api/v1/owner/facilities/${encodeURIComponent(clinicId)}/bills`,
      { signal },
    ),
};

export interface NurseProfile {
  user_id: string;
  full_name: string;
  staff_role: "nurse";
  license_number: string | null;
  verification_status: string;
}

export interface NurseClinicMembership {
  membership_id: string;
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  city: string;
}

export interface NurseCareTask {
  id: string;
  clinic_id: string;
  clinic_name: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  assigned_by_doctor_user_id: string;
  assigned_by_doctor_name: string;
  title: string;
  task_type: "vitals" | "medication_admin" | "dressing" | "sample_collection" | "observation" | "follow_up";
  priority: "routine" | "urgent";
  instructions: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
  completed_by_nurse_name: string | null;
  completion_notes: string;
  completed_at: string | null;
  created_at: string;
}

export interface PatientVitalsObservation {
  id: string;
  clinic_id: string;
  clinic_name: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  recorded_by_nurse_user_id: string;
  recorded_by_nurse_name: string;
  task_id: string | null;
  bp_systolic: number | null;
  bp_diastolic: number | null;
  pulse_bpm: number | null;
  temperature_c: number | null;
  spo2_percent: number | null;
  weight_kg: number | null;
  observation_note: string;
  recorded_at: string;
}

export interface NurseWorkspaceResponse {
  nurse: NurseProfile;
  clinics: NurseClinicMembership[];
  tasks: NurseCareTask[];
  recent_vitals: PatientVitalsObservation[];
}

export const nurseApi = {
  getWorkspace: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<NurseWorkspaceResponse>(
      `/api/v1/nurse/workspace${clinicId ? `?clinic_id=${encodeURIComponent(clinicId)}` : ""}`,
      { signal },
    ),

  updateTaskStatus: (
    taskId: string,
    payload: { status: "in_progress" | "completed" | "cancelled"; completion_notes: string },
  ) =>
    apiRequest<NurseCareTask>(`/api/v1/nurse/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      body: payload,
    }),

  recordVitals: (payload: {
    clinic_id: string;
    namma_arogya_id: string;
    task_id?: string | null;
    bp_systolic?: number | null;
    bp_diastolic?: number | null;
    pulse_bpm?: number | null;
    temperature_c?: number | null;
    spo2_percent?: number | null;
    weight_kg?: number | null;
    observation_note: string;
  }) =>
    apiRequest<PatientVitalsObservation>("/api/v1/nurse/vitals", {
      method: "POST",
      body: payload,
    }),
};

export const doctorApi = {
  startClinicSession: (payload: { clinic_id?: string; clinic_slug?: string }) =>
    apiRequest<{ status: string; active_session: DoctorActiveClinicSession }>(
      "/api/v1/auth/doctor/clinic-session/start",
      { method: "POST", body: payload },
    ),

  endClinicSession: () =>
    apiRequest<{
      status: string;
      released: boolean;
      released_clinic_id: string | null;
      message: string;
    }>("/api/v1/auth/doctor/clinic-session/end", { method: "POST" }),

  getWorkspace: (clinicSlugOrId: string, signal?: AbortSignal) =>
    apiRequest<DoctorWorkspaceResponse>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/workspace`,
      { signal },
    ),

  listClinicAppointments: (clinicSlugOrId: string, signal?: AbortSignal) =>
    apiRequest<{ clinic_id: string; items: DoctorQueueAppointment[] }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/appointments`,
      { signal },
    ),

  updateAppointmentStatus: (
    clinicSlugOrId: string,
    appointmentId: string,
    payload: { status: "completed" | "cancelled"; reason?: string },
  ) =>
    apiRequest<DoctorQueueAppointment>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/appointments/${encodeURIComponent(appointmentId)}`,
      { method: "PATCH", body: payload },
    ),

  lookupPatient: (clinicSlugOrId: string, nammaArogyaId: string) =>
    apiRequest<DoctorPatientHeader>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/lookup`,
      { method: "POST", body: { namma_arogya_id: nammaArogyaId } },
    ),

  getLongitudinalRecord: (clinicSlugOrId: string, patientId: string, signal?: AbortSignal) =>
    apiRequest<DoctorLongitudinalRecord>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/longitudinal-record`,
      { signal },
    ),

  createEncounter: (
    clinicSlugOrId: string,
    patientId: string,
    payload: {
      discipline: "medical" | "dental";
      encounter_date?: string;
      chief_complaint: string;
      examination_analysis: string;
      private_clinical_notes?: string | null;
      finalize_immediately?: boolean;
    },
  ) =>
    apiRequest<ClinicalEncounter>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/encounters`,
      { method: "POST", body: payload },
    ),

  finalizeEncounter: (clinicSlugOrId: string, encounterId: string) =>
    apiRequest<ClinicalEncounter>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/encounters/${encodeURIComponent(encounterId)}/finalize`,
      { method: "POST" },
    ),

  createPrescription: (
    clinicSlugOrId: string,
    encounterId: string,
    payload: {
      notes: string;
      items: Array<{
        medicine_name: string;
        dosage: string;
        frequency: string;
        duration: string;
        instructions: string;
      }>;
    },
  ) =>
    apiRequest<ClinicalPrescription>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/encounters/${encodeURIComponent(encounterId)}/prescriptions`,
      { method: "POST", body: payload },
    ),

  createHistoryEntry: (
    clinicSlugOrId: string,
    patientId: string,
    payload: {
      category: "allergy" | "medical_condition" | "dental_history" | "surgery";
      title: string;
      clinical_status: "active" | "resolved" | "completed";
      recorded_date?: string;
      details: string;
    },
  ) =>
    apiRequest<ClinicalHistoryEntry>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/history-entries`,
      { method: "POST", body: payload },
    ),

  createAddendum: (
    clinicSlugOrId: string,
    payload: {
      target_type: "encounter" | "prescription" | "history_entry";
      target_id: string;
      reason: string;
      correction_text: string;
    },
  ) =>
    apiRequest<ClinicalAddendum>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/addenda`,
      { method: "POST", body: payload },
    ),

  createAppointment: (
    clinicSlugOrId: string,
    patientId: string,
    payload: {
      scheduled_start_at: string;
      scheduled_end_at: string;
      visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
      notes: string;
    },
  ) =>
    apiRequest<ClinicalAppointment>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/appointments`,
      { method: "POST", body: payload },
    ),

  initiateReportUpload: (
    clinicSlugOrId: string,
    encounterId: string,
    payload: {
      title: string;
      report_category: "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
      filename: string;
      content_type: AllowedReportMime;
      size_bytes: number;
    },
  ) =>
    apiRequest<ReportUploadInitResponse>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/encounters/${encodeURIComponent(encounterId)}/reports/upload-url`,
      { method: "POST", body: payload },
    ),

  confirmReportUpload: (clinicSlugOrId: string, reportId: string) =>
    apiRequest<ClinicalReport>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/reports/${encodeURIComponent(reportId)}/confirm`,
      { method: "POST" },
    ),

  getReportDownloadUrl: (clinicSlugOrId: string, reportId: string) =>
    apiRequest<ReportDownloadUrlResponse>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/reports/${encodeURIComponent(reportId)}/download-url`,
      { method: "POST" },
    ),

  retractReport: (clinicSlugOrId: string, reportId: string, reason: string) =>
    apiRequest<ClinicalReport>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/reports/${encodeURIComponent(reportId)}/retract`,
      { method: "POST", body: { reason } },
    ),

  assignNurseTask: (
    clinicSlugOrId: string,
    patientId: string,
    payload: {
      title: string;
      task_type: "vitals" | "medication_admin" | "dressing" | "sample_collection" | "observation" | "follow_up";
      priority: "routine" | "urgent";
      instructions: string;
    },
  ) =>
    apiRequest<NurseCareTask>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/nurse-tasks`,
      { method: "POST", body: payload },
    ),

  getPatientNurseObservations: (clinicSlugOrId: string, patientId: string, signal?: AbortSignal) =>
    apiRequest<{ tasks: NurseCareTask[]; vitals: PatientVitalsObservation[] }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/nurse-observations`,
      { signal },
    ),

  createLabOrder: (
    clinicSlugOrId: string,
    patientId: string,
    payload: {
      encounter_id: string;
      test_name: string;
      order_category: LabOrderCategory;
      priority: "routine" | "urgent";
      specimen_or_instructions: string;
    },
  ) =>
    apiRequest<LabDiagnosticOrder>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/lab-orders`,
      { method: "POST", body: payload },
    ),

  getPatientLabOrders: (clinicSlugOrId: string, patientId: string, signal?: AbortSignal) =>
    apiRequest<{ items: LabDiagnosticOrder[] }>(
      `/api/v1/clinics/${encodeURIComponent(clinicSlugOrId)}/doctor/patients/${encodeURIComponent(patientId)}/lab-orders`,
      { signal },
    ),
};

export interface PharmacistProfile {
  user_id: string;
  full_name: string;
  staff_role: "pharmacist";
  license_number: string | null;
  verification_status: string;
  contact_phone?: string;
  store_or_lab_address?: string;
  gstin_number?: string | null;
  is_external?: boolean;
}

export interface PharmacistClinicMembership {
  membership_id: string;
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  city: string;
  address_line?: string;
  license_number?: string | null;
  gstin_number?: string | null;
  is_external_facility?: boolean;
}

export interface PrescriptionDispenseLog {
  id: string;
  clinic_id: string;
  clinic_name: string;
  prescription_id: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  dispensed_by_user_id: string;
  dispensed_by_name: string;
  dispense_status: "dispensed" | "partially_dispensed";
  dispensed_items_summary: string;
  batch_reference: string;
  pharmacist_notes: string;
  dispensed_at: string;
}

export interface PharmacyPrescription {
  id: string;
  status: "finalized" | "amended";
  issued_at: string;
  authoring_clinic_name: string;
  authoring_clinic_city: string;
  authoring_doctor_name: string;
  authoring_doctor_specialty: string;
  notes: string;
  items: PrescriptionItem[];
  dispense_logs: PrescriptionDispenseLog[];
}

export interface PharmacyPatientLookupResult {
  patient: {
    patient_id: string;
    namma_arogya_id: string;
    full_name: string;
  };
  prescriptions: PharmacyPrescription[];
}

export interface PharmacyWorkspace {
  pharmacist: PharmacistProfile;
  clinics: PharmacistClinicMembership[];
  recent_dispenses: PrescriptionDispenseLog[];
}

export const pharmacyApi = {
  register: (payload: {
    full_name: string;
    email: string;
    contact_phone: string;
    password: string;
    store_name: string;
    store_address: string;
    license_number: string;
    gstin_number: string;
    city: string;
    state: string;
  }) =>
    apiRequest<{
      session_active: boolean;
      email_verification_required: boolean;
      portal_role: "pharmacist";
      pharmacist: PharmacistProfile;
      store: PharmacistClinicMembership;
      message: string;
    }>("/api/v1/auth/pharmacy/register", {
      method: "POST",
      body: payload,
      skipAuthHeader: true,
    }),

  getWorkspace: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<PharmacyWorkspace>(
      clinicId
        ? `/api/v1/pharmacy/workspace?clinic_id=${encodeURIComponent(clinicId)}`
        : "/api/v1/pharmacy/workspace",
      { signal },
    ),

  lookupPrescriptions: (payload: { clinic_id: string; namma_arogya_id: string }) =>
    apiRequest<PharmacyPatientLookupResult>("/api/v1/pharmacy/lookup", {
      method: "POST",
      body: payload,
    }),

  recordDispense: (
    prescriptionId: string,
    payload: {
      clinic_id: string;
      dispense_status: "dispensed" | "partially_dispensed";
      dispensed_items_summary: string;
      batch_reference: string;
      pharmacist_notes: string;
    },
  ) =>
    apiRequest<PrescriptionDispenseLog>(
      `/api/v1/pharmacy/prescriptions/${encodeURIComponent(prescriptionId)}/dispense`,
      {
        method: "POST",
        body: payload,
        headers: { "Idempotency-Key": createIdempotencyKey() },
      },
    ),
};

export type ReceptionAppointmentStatus =
  | "scheduled"
  | "checked_in"
  | "completed"
  | "cancelled"
  | "no_show";

export interface ReceptionistProfile {
  user_id: string;
  full_name: string;
  staff_role: "receptionist";
  license_number: string | null;
  verification_status: string;
}

export interface ReceptionClinicMembership {
  membership_id: string;
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  city: string;
}

export interface ReceptionClinicDoctor {
  clinic_id: string;
  doctor_user_id: string;
  full_name: string;
  registration_number: string;
  discipline: "medical" | "dental";
  specialty: string;
}

export interface ReceptionQueueAppointment {
  id: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  clinic_id: string;
  clinic_name: string;
  clinic_city: string;
  doctor_user_id: string;
  doctor_name: string;
  doctor_specialty: string;
  encounter_id: string | null;
  scheduled_start_at: string;
  scheduled_end_at: string;
  visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
  status: ReceptionAppointmentStatus;
  booked_by_role: "doctor" | "patient" | "receptionist";
  cancellation_reason: string | null;
  queue_token: string | null;
  checked_in_at: string | null;
  checked_in_by_name: string | null;
  notes: string;
  created_at: string;
}

export interface ReceptionPatientLookupResult {
  patient_id: string;
  namma_arogya_id: string;
  full_name: string;
  preferred_locale: "en" | "kn";
}

export interface ReceptionWorkspace {
  receptionist: ReceptionistProfile;
  clinics: ReceptionClinicMembership[];
  doctors: ReceptionClinicDoctor[];
  queue: ReceptionQueueAppointment[];
}

export const receptionApi = {
  getWorkspace: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<ReceptionWorkspace>(
      clinicId
        ? `/api/v1/reception/workspace?clinic_id=${encodeURIComponent(clinicId)}`
        : "/api/v1/reception/workspace",
      { signal },
    ),

  lookupPatient: (payload: { clinic_id: string; namma_arogya_id: string }) =>
    apiRequest<ReceptionPatientLookupResult>("/api/v1/reception/patients/lookup", {
      method: "POST",
      body: payload,
    }),

  bookAppointment: (payload: {
    clinic_id: string;
    namma_arogya_id: string;
    doctor_user_id: string;
    scheduled_start_at: string;
    scheduled_end_at: string;
    visit_type: "consultation" | "follow_up" | "dental_procedure" | "review";
    notes: string;
    check_in_immediately: boolean;
  }) =>
    apiRequest<ReceptionQueueAppointment>("/api/v1/reception/appointments", {
      method: "POST",
      body: payload,
    }),

  checkInAppointment: (appointmentId: string) =>
    apiRequest<ReceptionQueueAppointment>(
      `/api/v1/reception/appointments/${encodeURIComponent(appointmentId)}/check-in`,
      { method: "POST" },
    ),

  updateAppointmentStatus: (
    appointmentId: string,
    payload: { status: "cancelled" | "no_show"; reason?: string },
  ) =>
    apiRequest<ReceptionQueueAppointment>(
      `/api/v1/reception/appointments/${encodeURIComponent(appointmentId)}`,
      { method: "PATCH", body: payload },
    ),

  listBills: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<{ bills: ClinicBill[]; summary: ClinicRevenueSummary }>(
      clinicId
        ? `/api/v1/reception/bills?clinic_id=${encodeURIComponent(clinicId)}`
        : "/api/v1/reception/bills",
      { signal },
    ),

  createBill: (payload: {
    clinic_id: string;
    namma_arogya_id: string;
    appointment_id?: string | null;
    items: Array<{
      description: string;
      category: BillItemCategory;
      quantity: number;
      unit_price_paise: number;
      gst_rate_bps: number;
    }>;
    discount_paise: number;
    mark_paid_immediately: boolean;
    payment_method?: BillPaymentMethod | null;
    payment_reference: string;
    notes: string;
  }) =>
    apiRequest<ClinicBill>("/api/v1/reception/bills", {
      method: "POST",
      body: payload,
      headers: { "Idempotency-Key": createIdempotencyKey() },
    }),

  recordBillPayment: (
    billId: string,
    payload: { payment_method: BillPaymentMethod; payment_reference: string },
  ) =>
    apiRequest<ClinicBill>(`/api/v1/reception/bills/${encodeURIComponent(billId)}/pay`, {
      method: "POST",
      body: payload,
      headers: { "Idempotency-Key": createIdempotencyKey() },
    }),

  voidBill: (billId: string, reason: string) =>
    apiRequest<ClinicBill>(`/api/v1/reception/bills/${encodeURIComponent(billId)}/void`, {
      method: "POST",
      body: { reason },
    }),
};

export type BillItemCategory = "consultation" | "procedure" | "lab" | "pharmacy" | "other";
export type BillPaymentStatus = "unpaid" | "paid" | "void";
export type BillPaymentMethod = "cash" | "upi" | "card" | "bank_transfer" | "insurance";

export interface ClinicBillItem {
  id: string;
  bill_id: string;
  description: string;
  category: BillItemCategory;
  quantity: number;
  unit_price_paise: number;
  gst_rate_bps: number;
  line_subtotal_paise: number;
  line_tax_paise: number;
  line_total_paise: number;
  sort_order: number;
}

export interface ClinicBill {
  id: string;
  bill_number: string;
  clinic_id: string;
  clinic_name: string;
  clinic_city: string;
  clinic_address_line: string;
  clinic_license_number: string | null;
  clinic_contact_phone: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  appointment_id: string | null;
  created_by_user_id: string;
  created_by_role: "receptionist" | "clinic_owner";
  currency_code: string;
  subtotal_paise: number;
  tax_paise: number;
  discount_paise: number;
  total_paise: number;
  payment_status: BillPaymentStatus;
  payment_method: BillPaymentMethod | null;
  payment_reference: string;
  paid_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
  items: ClinicBillItem[];
}

export interface ClinicRevenueSummary {
  total_bills: number;
  paid_count: number;
  unpaid_count: number;
  void_count: number;
  collected_paise: number;
  unpaid_paise: number;
  tax_collected_paise: number;
}

export type LabOrderCategory = "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other";
export type LabOrderStatus = "ordered" | "sample_collected" | "completed" | "cancelled";

export interface LabTechProfile {
  user_id: string;
  full_name: string;
  staff_role: "lab_technician";
  license_number: string | null;
  verification_status: string;
  contact_phone?: string;
  store_or_lab_address?: string;
  is_external?: boolean;
}

export interface LabClinicMembership {
  membership_id: string;
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  city: string;
  address_line?: string;
  license_number?: string | null;
  is_external_facility?: boolean;
}

export interface LabDiagnosticOrder {
  id: string;
  clinic_id: string;
  clinic_name: string;
  patient_id: string;
  patient_name: string;
  patient_namma_arogya_id: string;
  encounter_id: string;
  ordered_by_doctor_user_id: string;
  ordered_by_doctor_name: string;
  test_name: string;
  order_category: LabOrderCategory;
  priority: "routine" | "urgent";
  specimen_or_instructions: string;
  status: LabOrderStatus;
  report_id: string | null;
  processed_by_user_id: string | null;
  processed_by_name: string | null;
  technician_notes: string;
  sample_collected_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LabWorkspace {
  technician: LabTechProfile;
  clinics: LabClinicMembership[];
  orders: LabDiagnosticOrder[];
}

export interface LabOrderReportUploadInit {
  order_id: string;
  report_id: string;
  upload_url: string;
  upload_method: "PUT";
  required_content_type: AllowedReportMime;
  expires_in_seconds: number;
}

export interface LabOrderReportConfirmOutcome {
  order: LabDiagnosticOrder;
  report: ClinicalReport;
}

export const labApi = {
  register: (payload: {
    full_name: string;
    email: string;
    contact_phone: string;
    password: string;
    lab_name: string;
    license_number: string;
    is_external_lab: boolean;
    lab_address: string;
    city: string;
    state: string;
  }) =>
    apiRequest<{
      session_active: boolean;
      email_verification_required: boolean;
      portal_role: "lab_technician";
      technician: LabTechProfile;
      lab: LabClinicMembership;
      message: string;
    }>("/api/v1/auth/lab/register", {
      method: "POST",
      body: payload,
      skipAuthHeader: true,
    }),

  getWorkspace: (clinicId?: string, signal?: AbortSignal) =>
    apiRequest<LabWorkspace>(
      clinicId
        ? `/api/v1/lab/workspace?clinic_id=${encodeURIComponent(clinicId)}`
        : "/api/v1/lab/workspace",
      { signal },
    ),

  updateOrderStatus: (
    orderId: string,
    payload: { status: "sample_collected" | "cancelled"; technician_notes: string },
  ) =>
    apiRequest<LabDiagnosticOrder>(`/api/v1/lab/orders/${encodeURIComponent(orderId)}`, {
      method: "PATCH",
      body: payload,
    }),

  initiateReportUpload: (
    orderId: string,
    payload: {
      title: string;
      filename: string;
      content_type: AllowedReportMime;
      size_bytes: number;
    },
  ) =>
    apiRequest<LabOrderReportUploadInit>(
      `/api/v1/lab/orders/${encodeURIComponent(orderId)}/report/upload-url`,
      { method: "POST", body: payload },
    ),

  confirmReportUpload: (orderId: string, reportId: string, technicianNotes: string) =>
    apiRequest<LabOrderReportConfirmOutcome>(
      `/api/v1/lab/orders/${encodeURIComponent(orderId)}/report/${encodeURIComponent(reportId)}/confirm`,
      { method: "POST", body: { technician_notes: technicianNotes } },
    ),
};

export interface AccountProfileResponse {
  user_id: string;
  email: string;
  full_name: string;
  contact_phone: string | null;
  avatar_data_url: string | null;
  avatar_mime_type: "image/jpeg" | "image/png" | "image/webp" | null;
  avatar_updated_at: string | null;
}

export interface ProfileAvatarResponse {
  has_avatar: boolean;
  mime_type: "image/jpeg" | "image/png" | "image/webp" | null;
  avatar_data_url: string | null;
  updated_at: string | null;
}

export const profileApi = {
  getMe: (signal?: AbortSignal) =>
    apiRequest<AccountProfileResponse>("/api/v1/profile/me", { signal }),

  updateMe: (payload: { full_name?: string; contact_phone?: string }) =>
    apiRequest<AccountProfileResponse>("/api/v1/profile/me", {
      method: "PATCH",
      body: payload,
    }),

  getAvatar: (signal?: AbortSignal) =>
    apiRequest<ProfileAvatarResponse>("/api/v1/profile/avatar", { signal }),

  uploadAvatar: (payload: {
    mime_type: "image/jpeg" | "image/png" | "image/webp";
    image_base64: string;
  }) =>
    apiRequest<ProfileAvatarResponse>("/api/v1/profile/avatar", {
      method: "PUT",
      body: payload,
    }),

  deleteAvatar: () =>
    apiRequest<ProfileAvatarResponse>("/api/v1/profile/avatar", {
      method: "DELETE",
    }),
};

