/**
 * Deterministic contour-scoped TanStack Query Key Factory (CS-OPT-001).
 *
 * Grouping clinic-scoped keys under `['clinic', clinicId, ...]` allows immediate,
 * atomic removal of every clinic-scoped query during clinic switching or revocation.
 */

export const queryKeys = {
  health: {
    ready: () => ["health", "ready"] as const,
  },
  auth: {
    me: () => ["auth", "me"] as const,
    mfaStatus: () => ["auth", "mfa", "status"] as const,
  },
  profile: {
    me: () => ["profile", "me"] as const,
    avatar: () => ["profile", "avatar"] as const,
  },
  clinic: {
    all: () => ["clinic"] as const,
    scope: (clinicId: string) => ["clinic", clinicId] as const,
    sessionCheck: (clinicId: string) => ["clinic", clinicId, "session-check"] as const,
    profile: (clinicId: string) => ["clinic", clinicId, "profile"] as const,
    members: (clinicId: string) => ["clinic", clinicId, "members"] as const,
  },
  portal: {
    all: () => ["portal"] as const,
    profile: () => ["portal", "profile"] as const,
    records: () => ["portal", "records"] as const,
    accessLogs: () => ["portal", "access-logs"] as const,
    clinics: () => ["portal", "clinics"] as const,
    bills: () => ["portal", "bills"] as const,
    insuranceReadiness: () => ["portal", "v3", "insurance-readiness"] as const,
    family: () => ["portal", "v3", "family"] as const,
    consentOtps: () => ["portal", "v3", "consent-otps"] as const,
    emergencyOverrides: () => ["portal", "v3", "emergency-overrides"] as const,
    notifications: () => ["portal", "v3", "notifications"] as const,
    pharmacyBills: () => ["portal", "v3", "pharmacy-bills"] as const,
    referrals: () => ["portal", "v3", "referrals"] as const,
  },
  doctor: {
    all: () => ["doctor"] as const,
    workspace: (clinicSlug: string) => ["doctor", "workspace", clinicSlug] as const,
    clinicAppointments: (clinicSlug: string) =>
      ["doctor", "workspace", clinicSlug, "appointments"] as const,
    longitudinalRecord: (clinicSlug: string, patientId: string) =>
      ["doctor", "workspace", clinicSlug, "patient", patientId, "longitudinal"] as const,
    nurseObservations: (clinicSlug: string, patientId: string) =>
      ["doctor", "workspace", clinicSlug, "patient", patientId, "nurse-observations"] as const,
    labOrders: (clinicSlug: string, patientId: string) =>
      ["doctor", "workspace", clinicSlug, "patient", patientId, "lab-orders"] as const,
    insuranceStatus: (clinicSlug: string, patientId: string) =>
      ["doctor", "workspace", clinicSlug, "patient", patientId, "insurance-status"] as const,
    admissions: (clinicSlug: string) =>
      ["doctor", "workspace", clinicSlug, "v3", "admissions"] as const,
    beds: (clinicSlug: string) => ["doctor", "workspace", clinicSlug, "v3", "beds"] as const,
    escalations: (clinicSlug: string) =>
      ["doctor", "workspace", clinicSlug, "v3", "escalations"] as const,
    substitutions: (clinicSlug: string) =>
      ["doctor", "workspace", clinicSlug, "v3", "substitutions"] as const,
    templates: (clinicSlug: string) =>
      ["doctor", "workspace", clinicSlug, "v3", "templates"] as const,
    referrals: (clinicSlug: string) =>
      ["doctor", "workspace", clinicSlug, "v3", "referrals"] as const,
  },
  owner: {
    all: () => ["owner"] as const,
    facilities: () => ["owner", "facilities"] as const,
    staff: (clinicId: string) => ["owner", "facilities", clinicId, "staff"] as const,
    bills: (clinicId: string) => ["owner", "facilities", clinicId, "bills"] as const,
    financialAnalytics: () => ["owner", "v3", "financial-analytics"] as const,
    payroll: (clinicId: string) => ["owner", "facilities", clinicId, "v3", "payroll"] as const,
    expenses: (clinicId: string) => ["owner", "facilities", clinicId, "v3", "expenses"] as const,
  },
  nurse: {
    all: () => ["nurse"] as const,
    workspace: (clinicId?: string) => ["nurse", "workspace", clinicId ?? "all"] as const,
    handovers: (clinicId?: string) => ["nurse", "v3", "handovers", clinicId ?? "all"] as const,
    escalations: (clinicId?: string) =>
      ["nurse", "v3", "escalations", clinicId ?? "all"] as const,
  },
  pharmacy: {
    all: () => ["pharmacy"] as const,
    workspace: (clinicId?: string) => ["pharmacy", "workspace", clinicId ?? "all"] as const,
    inventory: (clinicId?: string) => ["pharmacy", "v3", "inventory", clinicId ?? "all"] as const,
    substitutions: (clinicId?: string) =>
      ["pharmacy", "v3", "substitutions", clinicId ?? "all"] as const,
    bills: (clinicId?: string) => ["pharmacy", "v3", "bills", clinicId ?? "all"] as const,
  },
  reception: {
    all: () => ["reception"] as const,
    workspace: (clinicId?: string) => ["reception", "workspace", clinicId ?? "all"] as const,
    bills: (clinicId?: string) => ["reception", "bills", clinicId ?? "all"] as const,
  },
  lab: {
    all: () => ["lab"] as const,
    workspace: (clinicId?: string) => ["lab", "workspace", clinicId ?? "all"] as const,
  },
  manager: {
    all: () => ["manager"] as const,
    workspace: (clinicId?: string) => ["manager", "workspace", clinicId ?? "all"] as const,
    staff: (clinicId?: string) => ["manager", "staff", clinicId ?? "all"] as const,
    liveActivity: (clinicId?: string) => ["manager", "live-activity", clinicId ?? "all"] as const,
    reports: (clinicId?: string) => ["manager", "reports", clinicId ?? "all"] as const,
    shifts: (clinicId?: string) => ["manager", "shifts", clinicId ?? "all"] as const,
    beds: (clinicId?: string) => ["manager", "beds", clinicId ?? "all"] as const,
    payroll: (clinicId?: string) => ["manager", "payroll", clinicId ?? "all"] as const,
    expenses: (clinicId?: string) => ["manager", "expenses", clinicId ?? "all"] as const,
  },
  platform: {
    all: () => ["platform"] as const,
    workspace: () => ["platform", "workspace"] as const,
    verifications: () => ["platform", "verifications"] as const,
    securityEvents: () => ["platform", "security-events"] as const,
    siemSummary: () => ["platform", "siem-summary"] as const,
    rbacMatrix: () => ["platform", "rbac-matrix"] as const,
  },
  insurance: {
    all: () => ["insurance"] as const,
    workspace: () => ["insurance", "workspace"] as const,
    plans: () => ["insurance", "plans"] as const,
  },
} as const;
