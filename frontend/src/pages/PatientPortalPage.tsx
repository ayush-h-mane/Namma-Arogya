import { DraftForm } from "../components/DraftForm";
import { LoadError } from "../components/LoadError";
import { ActionLabel } from "../components/ActionLabel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { InlineSkeleton } from "../components/InlineSkeleton";
import { PatientIdQrCard } from "../components/PatientIdQrCard";
import { PortalShell } from "../components/PortalShell";
import { ToastBanner } from "../components/ToastBanner";
import { PatientInsurancePanel } from "../components/v3/PatientInsurancePanel";
import { PatientV3Panel } from "../components/v3/PatientV3Panel";
import { ApiProblemError, authApi, portalApi, profileApi, type BloodGroup } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { switchAppLocale, type SupportedLocale } from "../lib/i18n";
import {
  getNameInitials,
  notifyProfileAvatarChanged,
  prepareProfileAvatarImage,
  PROFILE_AVATAR_CHANGED_EVENT,
  type PreparedAvatarImage,
} from "../lib/imageUpload";
import { useUrlTabState } from "../lib/navigationHistory";
import {
  printBillingReceiptSheet,
  printHealthSummarySheet,
  printPrescriptionSheet,
} from "../lib/printDocuments";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";
import { useDebounce } from "../lib/useDebounce";

interface PatientPortalPageProps {
  securityChannel: SecurityChannelController;
}

type PatientTab =
  | "summary"
  | "encounters"
  | "history"
  | "prescriptions"
  | "reports"
  | "appointments"
  | "bills"
  | "insurance"
  | "family"
  | "profile"
  | "access";

const PATIENT_TABS: readonly PatientTab[] = [
  "summary",
  "encounters",
  "history",
  "prescriptions",
  "reports",
  "appointments",
  "bills",
  "insurance",
  "family",
  "profile",
  "access",
];

export function PatientPortalPage({ securityChannel }: PatientPortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useUrlTabState<PatientTab>("profile", PATIENT_TABS);
  const [rxSearch, setRxSearch] = useState("");
  const debouncedRxSearch = useDebounce(rxSearch, 250);
  const [fullName, setFullName] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  const [permanentAddress, setPermanentAddress] = useState("");
  const [preferredLocale, setPreferredLocale] = useState<SupportedLocale>("en");
  const [bloodGroup, setBloodGroup] = useState<BloodGroup | "">("");
  const [emergencyName, setEmergencyName] = useState("");
  const [emergencyPhone, setEmergencyPhone] = useState("");
  const [knownAllergies, setKnownAllergies] = useState("");
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [pendingAvatarUpload, setPendingAvatarUpload] = useState<PreparedAvatarImage | null>(null);
  const [pendingAvatarRemove, setPendingAvatarRemove] = useState(false);
  const [savingProfileComposite, setSavingProfileComposite] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Track C (V2): Patient self-service appointment booking state
  const [bookClinicId, setBookClinicId] = useState("");
  const [bookDoctorId, setBookDoctorId] = useState("");
  const [bookStart, setBookStart] = useState("");
  const [bookVisitType, setBookVisitType] = useState<
    "consultation" | "follow_up" | "dental_procedure" | "review"
  >("consultation");
  const [bookNotes, setBookNotes] = useState("");
  const [bookMessage, setBookMessage] = useState<string | null>(null);
  const [bookError, setBookError] = useState<string | null>(null);

  const profileQuery = useQuery({
    queryKey: queryKeys.portal.profile(),
    queryFn: ({ signal }) => portalApi.getProfile(signal),
    retry: false,
  });

  const recordsQuery = useQuery({
    queryKey: queryKeys.portal.records(),
    queryFn: ({ signal }) => portalApi.getRecords(signal),
    enabled: Boolean(profileQuery.data?.patient_id),
    retry: false,
  });

  const accessLogsQuery = useQuery({
    queryKey: queryKeys.portal.accessLogs(),
    queryFn: ({ signal }) => portalApi.getAccessLogs(signal),
    enabled: Boolean(profileQuery.data?.patient_id),
    retry: false,
  });

  const clinicsDirectoryQuery = useQuery({
    queryKey: queryKeys.portal.clinics(),
    queryFn: ({ signal }) => portalApi.listClinics(signal),
    enabled: Boolean(profileQuery.data?.patient_id && activeTab === "appointments"),
    retry: false,
  });

  const billsQuery = useQuery({
    queryKey: queryKeys.portal.bills(),
    queryFn: ({ signal }) => portalApi.listBills(signal),
    enabled: Boolean(profileQuery.data?.patient_id),
    retry: false,
  });

  const bookAppointmentMutation = useMutation({
    mutationFn: () => {
      const start = new Date(bookStart);
      const end = new Date(start.getTime() + 30 * 60_000);
      return portalApi.bookAppointment({
        clinic_id: bookClinicId,
        doctor_user_id: bookDoctorId,
        scheduled_start_at: start.toISOString(),
        scheduled_end_at: end.toISOString(),
        visit_type: bookVisitType,
        notes: bookNotes.trim(),
      });
    },
    onSuccess: () => {
      setBookError(null);
      setBookMessage("Appointment booked and added to your clinic's schedule.");
      setBookStart("");
      setBookNotes("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.portal.records() });
    },
    onError: (err) => {
      setBookMessage(null);
      setBookError(err instanceof ApiProblemError ? err.detail : "Unable to book appointment.");
    },
  });

  const cancelAppointmentMutation = useMutation({
    mutationFn: (appointmentId: string) =>
      portalApi.cancelAppointment(appointmentId, "Cancelled by patient"),
    onSuccess: () => {
      setBookError(null);
      setBookMessage("Appointment cancelled.");
      void queryClient.invalidateQueries({ queryKey: queryKeys.portal.records() });
    },
    onError: (err) => {
      setBookMessage(null);
      setBookError(err instanceof ApiProblemError ? err.detail : "Unable to cancel appointment.");
    },
  });

  const revokeGrantMutation = useMutation({
    mutationFn: (grantId: string) => portalApi.revokeAccessGrant(grantId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.portal.accessLogs() });
    },
  });

  useEffect(() => {
    const profile = profileQuery.data;
    if (!profile) return;
    setFullName(profile.full_name);
    setContactNumber(profile.contact_number);
    setPermanentAddress(profile.permanent_address);
    setPreferredLocale(profile.preferred_locale);
    setBloodGroup(profile.blood_group ?? "");
    setEmergencyName(profile.emergency_contact_name ?? "");
    setEmergencyPhone(profile.emergency_contact_phone ?? "");
    setKnownAllergies(profile.known_allergies_summary ?? "");
  }, [profileQuery.data]);

  useEffect(() => {
    const ac = new AbortController();
    profileApi
      .getAvatar(ac.signal)
      .then((res) => {
        if (!ac.signal.aborted) {
          setAvatarUrl(res.avatar_data_url ?? null);
        }
      })
      .catch(() => {
        // Ignore gracefully when mocked routes omit /api/v1/profile/avatar
      });

    const onAvatarChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ avatarDataUrl?: string | null }>).detail;
      if (detail && "avatarDataUrl" in detail) {
        setAvatarUrl(detail.avatarDataUrl ?? null);
      }
    };
    window.addEventListener(PROFILE_AVATAR_CHANGED_EVENT, onAvatarChange);
    return () => {
      ac.abort();
      window.removeEventListener(PROFILE_AVATAR_CHANGED_EVENT, onAvatarChange);
    };
  }, []);

  const updateMutation = useMutation({
    mutationFn: () =>
      portalApi.updateProfile({
        full_name: fullName.trim(),
        contact_number: contactNumber.trim(),
        permanent_address: permanentAddress.trim(),
        preferred_locale: preferredLocale,
        blood_group: bloodGroup || null,
        emergency_contact_name: emergencyName.trim() || null,
        emergency_contact_phone: emergencyPhone.trim() || null,
        known_allergies_summary: knownAllergies.trim() || null,
      }),
    onSuccess: async (updated) => {
      setSaveError(null);
      setSaveMessage(t("portal.profileSaved"));
      queryClient.setQueryData(queryKeys.portal.profile(), updated);
      await switchAppLocale(updated.preferred_locale);
    },
    onError: (err) => {
      setSaveMessage(null);
      setSaveError(err instanceof ApiProblemError ? err.detail : "Unable to update profile.");
    },
  });

  const p = profileQuery.data;
  const hasFieldChanges = Boolean(
    p &&
      (fullName.trim() !== p.full_name.trim() ||
        contactNumber.trim() !== p.contact_number.trim() ||
        permanentAddress.trim() !== p.permanent_address.trim() ||
        preferredLocale !== p.preferred_locale ||
        (bloodGroup || null) !== (p.blood_group ?? null) ||
        (emergencyName.trim() || null) !== (p.emergency_contact_name ?? null) ||
        (emergencyPhone.trim() || null) !== (p.emergency_contact_phone ?? null) ||
        (knownAllergies.trim() || null) !== (p.known_allergies_summary ?? null)),
  );
  const hasAvatarChanges = Boolean(
    pendingAvatarUpload !== null || (pendingAvatarRemove && avatarUrl),
  );
  const hasProfileChanges = hasFieldChanges || hasAvatarChanges;
  const currentAvatarPreview = pendingAvatarRemove
    ? null
    : (pendingAvatarUpload?.preview_data_url ?? avatarUrl);

  async function handleCopyId() {
    const idValue = profileQuery.data?.namma_arogya_id;
    if (!idValue || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(idValue);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  async function handleLogout(allDevices: boolean) {
    try {
      if (allDevices) {
        await authApi.logoutAll();
        securityChannel.broadcast("LOGOUT_ALL");
      } else {
        await authApi.logout();
        securityChannel.broadcast("LOGOUT");
      }
    } catch {
      // Clear local RAM state regardless of network result
    } finally {
      clearAuthMemory();
      queryClient.clear();
      navigate("/login", { replace: true });
    }
  }

  async function handleProfilePhotoSelect(e: React.ChangeEvent<HTMLInputElement>) {
    setSaveError(null);
    setSaveMessage(null);
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const prepared = await prepareProfileAvatarImage(file);
      setPendingAvatarUpload(prepared);
      setPendingAvatarRemove(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Unable to process selected image.");
    }
  }

  function handleCancelEditProfile() {
    if (p) {
      setFullName(p.full_name);
      setContactNumber(p.contact_number);
      setPermanentAddress(p.permanent_address);
      setPreferredLocale(p.preferred_locale);
      setBloodGroup(p.blood_group ?? "");
      setEmergencyName(p.emergency_contact_name ?? "");
      setEmergencyPhone(p.emergency_contact_phone ?? "");
      setKnownAllergies(p.known_allergies_summary ?? "");
    }
    setPendingAvatarUpload(null);
    setPendingAvatarRemove(false);
    setSaveError(null);
    setIsEditingProfile(false);
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    if (!hasProfileChanges || savingProfileComposite) return;
    setSaveMessage(null);
    setSaveError(null);
    setSavingProfileComposite(true);
    try {
      if (pendingAvatarUpload) {
        const savedAvatar = await profileApi.uploadAvatar({
          mime_type: pendingAvatarUpload.mime_type,
          image_base64: pendingAvatarUpload.image_base64,
        });
        setAvatarUrl(savedAvatar.avatar_data_url ?? null);
        notifyProfileAvatarChanged(savedAvatar.avatar_data_url ?? null);
      } else if (pendingAvatarRemove && avatarUrl) {
        await profileApi.deleteAvatar();
        setAvatarUrl(null);
        notifyProfileAvatarChanged(null);
      }

      if (hasFieldChanges) {
        await updateMutation.mutateAsync();
      } else {
        setSaveMessage(t("portal.profileSaved"));
      }
      setPendingAvatarUpload(null);
      setPendingAvatarRemove(false);
      setIsEditingProfile(false);
      return true;
    } catch (err) {
      setSaveMessage(null);
      setSaveError(err instanceof ApiProblemError ? err.detail : "Unable to update profile.");
    } finally {
      setSavingProfileComposite(false);
    }
  }

  async function handleDownloadPatientReport(reportId: string) {
    setReportError(null);
    try {
      const dl = await portalApi.getReportDownloadUrl(reportId);
      window.open(dl.download_url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setReportError(
        err instanceof ApiProblemError ? err.detail : "Unable to open signed report download.",
      );
    }
  }

  const profileError =
    profileQuery.error instanceof ApiProblemError ? profileQuery.error : null;
  const records = recordsQuery.data;

  return (
    <PortalShell
      badgeLabel={t("portal.badge")}
      subtitle={
        profileQuery.data
          ? `${savingProfileComposite ? fullName.trim() : profileQuery.data.full_name} · ${profileQuery.data.namma_arogya_id}`
          : undefined
      }
      navLabel="Patient Portal Sections"
      sidebarTitle="Health Record"
      activeId={activeTab}
      onSelect={setActiveTab}
      onEditProfile={() => {
        setActiveTab("profile");
        setIsEditingProfile(true);
      }}
      items={[
        { id: "profile", label: "Profile" },
        { id: "summary", label: "Summary" },
        {
          id: "encounters",
          label: "Examinations & Visits",
          badge: records?.encounters.length ?? 0,
        },
        {
          id: "history",
          label: "Medical, Dental & Surgeries",
          badge:
            (records?.history_entries.length ?? 0) +
            (records?.surgeries.length ?? 0),
        },
        {
          id: "prescriptions",
          label: "Prescriptions",
          badge: records?.prescriptions.length ?? 0,
          accent: "orange",
        },
        {
          id: "reports",
          label: "Reports",
          badge: records?.reports?.length ?? 0,
        },
        {
          id: "appointments",
          label: "Appointments",
          badge: records?.appointments.length ?? 0,
          accent: "orange",
        },
        {
          id: "bills",
          label: "Bills & Receipts",
          badge: billsQuery.data?.items.length ?? 0,
        },
        { id: "insurance", label: "Health Insurance", accent: "orange" },
        { id: "family", label: "Family & Consent" },
        { id: "access", label: "Who Viewed My Record" },
      ]}
      onSignOut={() => void handleLogout(false)}
      onSignOutAll={() => void handleLogout(true)}
    >
        {profileQuery.isLoading ? (
          <section className="cs-skeleton-card" role="status" aria-live="polite">
            <div className="cs-skeleton-block" style={{ width: 160, height: 14 }} />
            <div className="cs-skeleton-block" style={{ width: "52%", height: 28 }} />
            <div className="cs-skeleton-block" style={{ width: "78%", height: 14 }} />
            <p className="cs-muted" style={{ margin: "0.25rem 0 0" }}>
              {t("portal.loading")}
            </p>
          </section>
        ) : profileError?.code === "PORTAL_ROLE_MISMATCH" ? (
          <section className="cs-card" role="alert" data-testid="portal-role-mismatch">
            <h2>{t("portal.noProfileTitle")}</h2>
            <p className="cs-alert cs-alert-error">{profileError.detail}</p>
            <div className="cs-topbar-actions" style={{ marginTop: "1rem" }}>
              <button
                type="button"
                className="cs-btn cs-btn-primary"
                onClick={() => void handleLogout(false)}
              >
                {t("auth.signOut")}
              </button>
            </div>
          </section>
        ) : profileError?.code === "PATIENT_PROFILE_NOT_FOUND" ? (
          <section className="cs-card">
            <h2>{t("portal.noProfileTitle")}</h2>
            <p className="cs-muted">{t("portal.noProfileBody")}</p>
            <div className="cs-topbar-actions">
              <button
                type="button"
                className="cs-btn cs-btn-primary"
                onClick={() => void handleLogout(false)}
              >
                {t("auth.signOut")}
              </button>
              <Link to="/register" className="cs-btn cs-btn-secondary cs-link-btn">
                {t("register.title")}
              </Link>
            </div>
          </section>
        ) : profileQuery.isError ? (
          <section className="cs-card">
            <p className="cs-alert cs-alert-error" role="alert">
              {profileError?.detail || "Unable to load patient profile. Please sign in again."}
            </p>
            <Link to="/login" className="cs-btn cs-btn-primary cs-link-btn">
              {t("auth.backToSignIn")}
            </Link>
          </section>
        ) : profileQuery.data ? (
          <>
            <PatientIdQrCard
              patientId={profileQuery.data.namma_arogya_id}
              fullName={profileQuery.data.full_name}
              copied={copied}
              onCopy={() => void handleCopyId()}
            />

            {/* Concise Health Summary Banner (OD-04 Deterministic Rollup) */}
            {recordsQuery.isLoading && (
              <section role="status" aria-label="Loading health summary">
                <div className="cs-kpi-grid">
                  {Array.from({ length: 5 }, (_, index) => (
                    <div key={index} className="cs-skeleton-block" style={{ height: 108 }} />
                  ))}
                </div>
                <InlineSkeleton rows={4} label="Loading health records..." />
              </section>
            )}
            {recordsQuery.isError && !records && (
              <EmptyState
                title="Health records could not be loaded"
                description="Check your connection and try again."
                action={<button type="button" className="cs-btn cs-btn-secondary" onClick={() => void recordsQuery.refetch()}>Retry</button>}
              />
            )}
            {records && (
              <>
                <section className="cs-kpi-grid" aria-label="Health record snapshot">
                  <button
                    type="button"
                    className={`cs-kpi-card ${records.summary.active_allergies.length ? "cs-kpi-card-alert" : ""}`}
                    onClick={() => setActiveTab("history")}
                  >
                    <span className="cs-kpi-label">Active Allergies</span>
                    <span className="cs-kpi-value">{records.summary.active_allergies.length}</span>
                    <span className="cs-kpi-hint">
                      {records.summary.active_allergies.length ? "View alerts" : "None recorded"}
                    </span>
                  </button>
                  <button type="button" className="cs-kpi-card" onClick={() => setActiveTab("encounters")}>
                    <span className="cs-kpi-label">Visits</span>
                    <span className="cs-kpi-value">{records.encounters.length}</span>
                    <span className="cs-kpi-hint">Medical &amp; dental</span>
                  </button>
                  <button type="button" className="cs-kpi-card" onClick={() => setActiveTab("prescriptions")}>
                    <span className="cs-kpi-label">Prescriptions</span>
                    <span className="cs-kpi-value">{records.prescriptions.length}</span>
                    <span className="cs-kpi-hint">Printable Rx</span>
                  </button>
                  <button type="button" className="cs-kpi-card" onClick={() => setActiveTab("reports")}>
                    <span className="cs-kpi-label">Reports</span>
                    <span className="cs-kpi-value">{records.reports?.length ?? 0}</span>
                    <span className="cs-kpi-hint">Verified PDFs</span>
                  </button>
                  <button type="button" className="cs-kpi-card" onClick={() => setActiveTab("appointments")}>
                    <span className="cs-kpi-label">Appointments</span>
                    <span className="cs-kpi-value">{records.appointments.length}</span>
                    <span className="cs-kpi-hint">Book or review</span>
                  </button>
                </section>

                <section className="cs-card" data-testid="patient-concise-summary">
                <div className="cs-section-header">
                  <span className="cs-badge">Concise History Summary (Read-Only)</span>
                  <button
                    type="button"
                    className="cs-btn cs-btn-quiet"
                    onClick={() =>
                      printHealthSummarySheet({
                        patient: profileQuery.data!,
                        summary: records.summary,
                        prescriptions: records.prescriptions,
                      })
                    }
                  >
                    {t("portal.printSummary")}
                  </button>
                </div>
                <dl className="cs-meta-grid">
                  <div className={records.summary.active_allergies.length ? "cs-meta-allergy" : ""}>
                    <dt>Active Allergies</dt>
                    <dd>
                      {records.summary.active_allergies.length
                        ? records.summary.active_allergies.join(", ")
                        : "None recorded"}
                    </dd>
                  </div>
                  <div>
                    <dt>Ongoing Medical / Dental Conditions</dt>
                    <dd>
                      {records.summary.ongoing_conditions.length
                        ? records.summary.ongoing_conditions.join(", ")
                        : "None recorded"}
                    </dd>
                  </div>
                  <div>
                    <dt>Surgeries</dt>
                    <dd>
                      {records.summary.recent_surgeries.length
                        ? records.summary.recent_surgeries.join(", ")
                        : "None recorded"}
                    </dd>
                  </div>
                  <div>
                    <dt>Finalized Visits &amp; Prescriptions</dt>
                    <dd>
                      {records.summary.total_finalized_encounters} visits ·{" "}
                      {records.summary.active_prescriptions_count} Rx
                    </dd>
                  </div>
                </dl>
              </section>
              </>
            )}

            <div key={activeTab} className="cs-tab-panel">
            {activeTab === "profile" && (
              <section className="cs-card">
                <div className="cs-profile-hero">
                  <div className="cs-profile-hero-left">
                    <div className="cs-avatar-circle cs-avatar-lg" aria-label="Profile photo">
                      {currentAvatarPreview ? (
                        <img src={currentAvatarPreview} alt={profileQuery.data.full_name} />
                      ) : (
                        <span>{getNameInitials(profileQuery.data.full_name)}</span>
                      )}
                    </div>
                    <div>
                      <h2 style={{ margin: 0 }}>{t("portal.profileTitle")}</h2>
                      <p className="cs-muted" style={{ margin: "0.2rem 0 0" }}>
                        {t("portal.profileHint")}
                      </p>
                    </div>
                  </div>
                  <div className="cs-action-row">
                    {!isEditingProfile ? (
                      <button
                        type="button"
                        className="cs-btn cs-btn-secondary"
                        data-testid="edit-profile-btn"
                        onClick={() => {
                          setSaveError(null);
                          setSaveMessage(null);
                          setIsEditingProfile(true);
                        }}
                      >
                        {t("portal.editProfile", "Edit Profile")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="cs-btn cs-btn-quiet"
                        data-testid="cancel-edit-profile-btn"
                        disabled={savingProfileComposite}
                        onClick={handleCancelEditProfile}
                      >
                        &times; {t("portal.cancelEdit", "Cancel")}
                      </button>
                    )}
                  </div>
                </div>

                {saveError && (
                  <div style={{ marginTop: "0.85rem" }}>
                    <ToastBanner
                      tone="error"
                      message={saveError}
                      onDismiss={() => setSaveError(null)}
                    />
                  </div>
                )}
                {saveMessage && (
                  <div style={{ marginTop: "0.85rem" }}>
                    <ToastBanner
                      tone="info"
                      message={saveMessage}
                      onDismiss={() => setSaveMessage(null)}
                      testId="patient-profile-saved-toast"
                    />
                  </div>
                )}

                <dl className="cs-meta-grid">
                  <div>
                    <dt>{t("portal.emailReadOnly")}</dt>
                    <dd data-testid="portal-email">{profileQuery.data.email}</dd>
                  </div>
                  <div>
                    <dt>{t("portal.statusLabel")}</dt>
                    <dd>{profileQuery.data.status}</dd>
                  </div>
                  <div>
                    <dt>{t("portal.consentRecorded")}</dt>
                    <dd>
                      {(() => {
                        const latestConsent = profileQuery.data.consents[0];
                        return latestConsent
                          ? `${latestConsent.consent_version} (${
                              latestConsent.accepted ? "Accepted" : "Pending"
                            })`
                          : "Pending";
                      })()}
                    </dd>
                  </div>
                </dl>

                {!isEditingProfile ? (
                  <dl className="cs-meta-grid" style={{ marginTop: "1rem" }}>
                    <div>
                      <dt>{t("register.fullName")}</dt>
                      <dd>{profileQuery.data.full_name}</dd>
                    </div>
                    <div>
                      <dt>{t("register.contactNumber")}</dt>
                      <dd>{profileQuery.data.contact_number}</dd>
                    </div>
                    <div>
                      <dt>{t("register.permanentAddress")}</dt>
                      <dd>{profileQuery.data.permanent_address}</dd>
                    </div>
                    <div>
                      <dt>{t("app.languageLabel")}</dt>
                      <dd>{profileQuery.data.preferred_locale === "kn" ? "ಕನ್ನಡ (Kannada)" : "English"}</dd>
                    </div>
                    <div>
                      <dt>Blood Group</dt>
                      <dd>{profileQuery.data.blood_group || "Not specified"}</dd>
                    </div>
                    <div>
                      <dt>Emergency Contact</dt>
                      <dd>
                        {profileQuery.data.emergency_contact_name
                          ? `${profileQuery.data.emergency_contact_name}${
                              profileQuery.data.emergency_contact_phone
                                ? ` (${profileQuery.data.emergency_contact_phone})`
                                : ""
                            }`
                          : "Not specified"}
                      </dd>
                    </div>
                    <div>
                      <dt>Known Allergies Summary</dt>
                      <dd>{profileQuery.data.known_allergies_summary || "None recorded"}</dd>
                    </div>
                  </dl>
                ) : (
                  <DraftForm
                    draft="patient-profile"
                    fields={{
                      fullName: [fullName, setFullName],
                      contactNumber: [contactNumber, setContactNumber],
                      permanentAddress: [permanentAddress, setPermanentAddress],
                      preferredLocale: [preferredLocale, setPreferredLocale],
                      bloodGroup: [bloodGroup, setBloodGroup],
                      emergencyName: [emergencyName, setEmergencyName],
                      emergencyPhone: [emergencyPhone, setEmergencyPhone],
                      knownAllergies: [knownAllergies, setKnownAllergies],
                    }} onSubmit={handleSaveProfile} className="cs-form cs-profile-form">
                    <div className="cs-profile-photo-row">
                      <div className="cs-avatar-circle cs-avatar-lg" aria-hidden="true">
                        {currentAvatarPreview ? (
                          <img src={currentAvatarPreview} alt={fullName || "Profile"} />
                        ) : (
                          <span>{getNameInitials(fullName || profileQuery.data.full_name)}</span>
                        )}
                      </div>
                      <div className="cs-profile-photo-actions">
                        <label className="cs-btn cs-btn-secondary cs-btn-compact cs-avatar-upload-btn">
                          <span>
                            {currentAvatarPreview
                              ? t("portal.changePhoto", "Change photo")
                              : t("portal.uploadPhoto", "Upload photo")}
                          </span>
                          <input
                            disabled={savingProfileComposite}
                            type="file"
                            data-testid="patient-avatar-input"
                            accept="image/jpeg,image/png,image/webp"
                            onChange={(e) => void handleProfilePhotoSelect(e)}
                            style={{ display: "none" }}
                          />
                        </label>
                        {currentAvatarPreview && (
                          <button
                            disabled={savingProfileComposite}
                            type="button"
                            className="cs-btn cs-btn-quiet cs-btn-compact"
                            data-testid="patient-remove-avatar-btn"
                            onClick={() => {
                              setPendingAvatarUpload(null);
                              setPendingAvatarRemove(true);
                              setSaveMessage(null);
                            }}
                          >
                            {t("portal.removePhoto", "Remove photo")}
                          </button>
                        )}
                        <span className="cs-field-hint">{t("portal.profilePhotoHint")}</span>
                      </div>
                    </div>

                    <label className="cs-field">
                      <span>{t("register.fullName")}</span>
                      <input
                        disabled={savingProfileComposite}
                        name="full_name"
                        type="text"
                        required
                        minLength={2}
                        maxLength={150}
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                      />
                    </label>

                    <label className="cs-field">
                      <span>{t("register.contactNumber")}</span>
                      <input
                        disabled={savingProfileComposite}
                        name="contact_number"
                        type="tel"
                        required
                        minLength={10}
                        maxLength={20}
                        value={contactNumber}
                        onChange={(e) => setContactNumber(e.target.value)}
                      />
                    </label>

                    <label className="cs-field">
                      <span>{t("register.permanentAddress")}</span>
                      <textarea
                        disabled={savingProfileComposite}
                        name="permanent_address"
                        required
                        minLength={5}
                        maxLength={500}
                        rows={3}
                        value={permanentAddress}
                        onChange={(e) => setPermanentAddress(e.target.value)}
                      />
                    </label>

                    <label className="cs-field">
                      <span>{t("app.languageLabel")}</span>
                      <select
                        disabled={savingProfileComposite}
                        name="preferred_locale"
                        value={preferredLocale}
                        onChange={(e) => setPreferredLocale(e.target.value as SupportedLocale)}
                      >
                        <option value="en">English</option>
                        <option value="kn">ಕನ್ನಡ (Kannada)</option>
                      </select>
                    </label>

                    <div className="cs-grid-2">
                      <label className="cs-field" htmlFor="patient-blood-group">
                        <span>Blood Group (optional)</span>
                        <select
                          disabled={savingProfileComposite}
                          id="patient-blood-group"
                          name="blood_group"
                          value={bloodGroup}
                          onChange={(e) => setBloodGroup(e.target.value as BloodGroup | "")}
                        >
                          <option value="">Not specified</option>
                          {(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const).map((bg) => (
                            <option key={bg} value={bg}>
                              {bg}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="cs-field" htmlFor="patient-emergency-name">
                        <span>Emergency Contact Name (optional)</span>
                        <input
                          disabled={savingProfileComposite}
                          id="patient-emergency-name"
                          name="emergency_contact_name"
                          minLength={2}
                          maxLength={150}
                          value={emergencyName}
                          onChange={(e) => setEmergencyName(e.target.value)}
                        />
                      </label>
                      <label className="cs-field" htmlFor="patient-emergency-phone">
                        <span>Emergency Contact Phone (optional)</span>
                        <input
                          disabled={savingProfileComposite}
                          id="patient-emergency-phone"
                          name="emergency_contact_phone"
                          type="tel"
                          minLength={10}
                          maxLength={20}
                          value={emergencyPhone}
                          onChange={(e) => setEmergencyPhone(e.target.value)}
                        />
                      </label>
                      <label className="cs-field" htmlFor="patient-known-allergies">
                        <span>Known Allergies Summary (optional)</span>
                        <input
                          disabled={savingProfileComposite}
                          id="patient-known-allergies"
                          name="known_allergies_summary"
                          maxLength={500}
                          placeholder="e.g., Penicillin, Sulfa drugs"
                          value={knownAllergies}
                          onChange={(e) => setKnownAllergies(e.target.value)}
                        />
                      </label>
                    </div>

                    {!hasProfileChanges && (
                      <p className="cs-muted" style={{ margin: 0, fontSize: "0.84rem" }}>
                        {t("portal.noChangesYet")}
                      </p>
                    )}

                    {hasProfileChanges && (
                      <div className="cs-action-row">
                        <button
                          disabled={savingProfileComposite}
                          type="submit"
                          className="cs-btn cs-btn-primary"
                          data-testid="save-profile-btn"
                        >
                          <ActionLabel pending={savingProfileComposite} idle={t("portal.saveUpdatedProfile", "Save updated profile")} busy={t("portal.savingProfile")} />
                        </button>
                      </div>
                    )}
                  </DraftForm>
                )}
              </section>
            )}

            {activeTab === "summary" && records && (
              <section className="cs-card">
                <h2>Recent Finalized Clinical Visits</h2>
                {records.summary.recent_encounter_headlines.length === 0 ? (
                  <EmptyState title="No finalized clinical visits recorded yet." description="Your visits appear here after your doctor finalizes them." />
                ) : (
                  <div className="cs-record-list">
                    {records.summary.recent_encounter_headlines.map((h) => (
                      <article key={h.encounter_id} className="cs-record-item">
                        <span className="cs-badge">
                          {h.discipline.toUpperCase()} · {h.status.toUpperCase()}
                        </span>
                        <h4 style={{ margin: "0.35rem 0 0.15rem" }}>{h.chief_complaint}</h4>
                        <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                          {h.encounter_date} · {h.doctor_name} · {h.clinic_name}
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {activeTab === "encounters" && records && (
              <section className="cs-card" data-testid="patient-encounters-list">
                <h2>Finalized Examinations, Analysis &amp; Visits (Read-Only)</h2>
                {records.encounters.length === 0 ? (
                  <EmptyState title="No finalized visits yet. Doctor drafts stay private until finalized." description="Your visits appear here after your doctor finalizes them." />
                ) : (
                  <div className="cs-record-list">
                    {records.encounters.map((enc) => (
                      <article key={enc.id} className="cs-record-item">
                        <span className="cs-badge">
                          {enc.discipline.toUpperCase()} · {enc.status.toUpperCase()}
                        </span>
                        <h3 style={{ margin: "0.35rem 0 0.15rem" }}>{enc.chief_complaint}</h3>
                        <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                          {enc.encounter_date} · {enc.authoring_doctor_name} (
                          {enc.authoring_doctor_specialty}) · {enc.authoring_clinic_name},{" "}
                          {enc.authoring_clinic_city}
                        </div>
                        {enc.examination_analysis && (
                          <p style={{ margin: "0.6rem 0 0" }}>
                            <strong>Examination &amp; Analysis:</strong> {enc.examination_analysis}
                          </p>
                        )}
                        {enc.addenda.map((ad) => (
                          <div key={ad.id} className="cs-addendum-box">
                            <strong>Clinician Addendum ({ad.authoring_doctor_name}):</strong>{" "}
                            <em>{ad.reason}</em> — {ad.correction_text}
                          </div>
                        ))}
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {activeTab === "history" && records && (
              <section className="cs-card" data-testid="patient-history-list">
                <h2>Medical &amp; Dental History and Surgeries (Read-Only)</h2>
                {[...records.history_entries, ...records.surgeries].length === 0 ? (
                  <EmptyState title="No medical history, dental history, allergies, or surgeries recorded yet." description="Share your history with your clinician at your next appointment." />
                ) : (
                  <div className="cs-record-list">
                    {[...records.history_entries, ...records.surgeries].map((h) => (
                      <article key={h.id} className="cs-record-item">
                        <span className="cs-badge">
                          {h.category.replace("_", " ")} · {h.clinical_status}
                        </span>
                        <h4 style={{ margin: "0.35rem 0 0.15rem" }}>{h.title}</h4>
                        <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                          {h.recorded_date} · {h.authoring_doctor_name} · {h.authoring_clinic_name}
                        </div>
                        {h.details && <p style={{ margin: "0.4rem 0 0" }}>{h.details}</p>}
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {activeTab === "prescriptions" && records && (
              <section className="cs-card" data-testid="patient-prescriptions-list">
                <h2>Finalized Prescriptions (Read-Only)</h2>
                {records.prescriptions.length === 0 ? (
                  <EmptyState
                    title="No finalized prescriptions yet"
                    description="Prescriptions finalized by your treating doctors will appear here for printing and pharmacy verification."
                  />
                ) : (
                  <>
                    <div className="cs-filter-bar">
                      <input
                        type="search"
                        className="cs-search-input"
                        aria-label="Filter prescriptions by medicine, doctor, or clinic"
                        placeholder="Search medicine, doctor, or clinic..."
                        value={rxSearch}
                        onChange={(e) => setRxSearch(e.target.value)}
                      />
                    </div>
                    <div className="cs-record-list">
                      {records.prescriptions
                        .filter((rx) => {
                          const q = debouncedRxSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            rx.authoring_doctor_name.toLowerCase().includes(q) ||
                            rx.authoring_clinic_name.toLowerCase().includes(q) ||
                            rx.items.some((it) => it.medicine_name.toLowerCase().includes(q))
                          );
                        })
                        .map((rx) => (
                      <article key={rx.id} className="cs-record-item">
                        <div className="cs-record-header">
                          <div>
                            <span className="cs-badge">{rx.status.toUpperCase()}</span>
                            <div className="cs-muted" style={{ fontSize: "0.84rem", marginTop: "0.3rem" }}>
                              {rx.authoring_doctor_name} ({rx.authoring_doctor_specialty}) ·{" "}
                              {rx.authoring_clinic_name}, {rx.authoring_clinic_city}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="cs-btn cs-btn-quiet"
                            onClick={() =>
                              printPrescriptionSheet({
                                prescription: rx,
                                patientName: profileQuery.data!.full_name,
                                patientId: profileQuery.data!.namma_arogya_id,
                              })
                            }
                          >
                            {t("portal.printPrescription")}
                          </button>
                        </div>
                        {rx.notes && <p>{rx.notes}</p>}
                        <div className="cs-table-wrap">
                          <table className="cs-rx-table">
                            <thead>
                              <tr>
                                <th>Medicine</th>
                                <th>Dosage</th>
                                <th>Frequency</th>
                                <th>Duration</th>
                                <th>Instructions</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rx.items.map((it) => (
                                <tr key={it.id}>
                                  <td>{it.medicine_name}</td>
                                  <td>{it.dosage}</td>
                                  <td>{it.frequency}</td>
                                  <td>{it.duration}</td>
                                  <td>{it.instructions || "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        {rx.dispense_logs && rx.dispense_logs.length > 0 && (
                          <div style={{ marginTop: "0.75rem" }}>
                            <strong style={{ fontSize: "0.84rem" }}>
                              Pharmacy Dispense Status (Read-Only)
                            </strong>
                            <ul className="cs-member-list" style={{ marginTop: "0.35rem" }}>
                              {rx.dispense_logs.map((dl) => (
                                <li key={dl.id} className="cs-member-row">
                                  <div>
                                    <span className="cs-badge cs-badge-success">
                                      {dl.dispense_status.replace("_", " ")}
                                    </span>{" "}
                                    <strong>{dl.clinic_name}</strong> · {dl.dispensed_by_name}
                                    {dl.batch_reference ? ` · Batch: ${dl.batch_reference}` : ""}
                                    {dl.dispensed_items_summary && (
                                      <div
                                        className="cs-muted"
                                        style={{ fontSize: "0.84rem", marginBottom: 0 }}
                                      >
                                        {dl.dispensed_items_summary}
                                      </div>
                                    )}
                                  </div>
                                  <span className="cs-muted" style={{ fontSize: "0.8rem" }}>
                                    {new Date(dl.dispensed_at).toLocaleString()}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </article>
                    ))}
                    </div>
                  </>
                )}
              </section>
            )}

            {activeTab === "reports" && records && (
              <section className="cs-card" data-testid="patient-reports-list">
                <h2>Verified Diagnostic Reports (Read-Only)</h2>
                <p className="cs-muted">
                  Only magic-byte verified reports attached to finalized visits are visible here.
                  Downloads use audited 60-second private S3 signed links.
                </p>
                {reportError && (
                  <div style={{ marginBottom: "0.75rem" }}>
                    <ToastBanner
                      tone="error"
                      message={reportError}
                      onDismiss={() => setReportError(null)}
                    />
                  </div>
                )}
                {!(records.reports && records.reports.length) ? (
                  <EmptyState title="No verified diagnostic reports available yet." description="Reports appear here once your clinic verifies them and finalizes the visit." />
                ) : (
                  <div className="cs-record-list">
                    {records.reports.map((rep) => (
                      <article key={rep.id} className="cs-record-item">
                        <div className="cs-record-header">
                          <div>
                            <span className="cs-badge">
                              {rep.report_category.replace("_", " ")} · VERIFIED
                            </span>
                            <h4 style={{ margin: "0.35rem 0 0.15rem" }}>{rep.title}</h4>
                            <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                              {rep.original_filename} ({Math.max(1, Math.round(rep.size_bytes / 1024))} KB) ·{" "}
                              {rep.authoring_doctor_name} · {rep.authoring_clinic_name},{" "}
                              {rep.authoring_clinic_city}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="cs-btn cs-btn-primary"
                            onClick={() => void handleDownloadPatientReport(rep.id)}
                          >
                            Download Report
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {activeTab === "appointments" && records && (
              <section className="cs-card" data-testid="patient-appointments-list">
                <h2>Book an Appointment</h2>
                <p className="cs-muted">
                  Choose a participating Namma Arogya clinic and verified doctor to schedule a
                  30-minute visit directly.
                </p>

                {clinicsDirectoryQuery.isLoading ? (
                  <InlineSkeleton label="Loading participating clinics..." />
                ) : clinicsDirectoryQuery.isError && !clinicsDirectoryQuery.data ? (
                  <LoadError retry={() => void clinicsDirectoryQuery.refetch()} />
                ) : !clinicsDirectoryQuery.data?.items.length ? (
                  <EmptyState title="No clinics available" description="Check again later or contact your clinic to book directly." />
                ) : (
                <DraftForm
                  draft="appointment"
                  fields={{
                    bookClinicId: [bookClinicId, setBookClinicId],
                    bookDoctorId: [bookDoctorId, setBookDoctorId],
                    bookStart: [bookStart, setBookStart],
                    bookVisitType: [bookVisitType, setBookVisitType],
                    bookNotes: [bookNotes, setBookNotes],
                  }}
                  className="cs-form"
                  style={{ marginBottom: "1.5rem" }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    setBookMessage(null);
                    setBookError(null);
                    bookAppointmentMutation.mutate();
                  }}
                >
                  <div className="cs-grid-2">
                    <label className="cs-field">
                      <span>Participating clinic</span>
                      <select
                        required
                        disabled={bookAppointmentMutation.isPending}
                        value={bookClinicId}
                        onChange={(e) => {
                          setBookClinicId(e.target.value);
                          setBookDoctorId("");
                        }}
                      >
                        <option value="">Select a clinic...</option>
                        {(clinicsDirectoryQuery.data?.items ?? []).map((c) => (
                          <option key={c.clinic_id} value={c.clinic_id}>
                            {c.clinic_name} — {c.city}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="cs-field">
                      <span>Verified doctor</span>
                      <select
                        required
                        disabled={!bookClinicId || bookAppointmentMutation.isPending}
                        value={bookDoctorId}
                        onChange={(e) => setBookDoctorId(e.target.value)}
                      >
                        <option value="">Select a doctor...</option>
                        {(
                          (clinicsDirectoryQuery.data?.items ?? []).find(
                            (c) => c.clinic_id === bookClinicId,
                          )?.doctors ?? []
                        ).map((d) => (
                          <option key={d.doctor_user_id} value={d.doctor_user_id}>
                            {d.full_name} ({d.specialty})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="cs-field">
                      <span>Preferred date &amp; time</span>
                      <input
                        type="datetime-local"
                        required
                        disabled={bookAppointmentMutation.isPending}
                        value={bookStart}
                        onChange={(e) => setBookStart(e.target.value)}
                      />
                    </label>

                    <label className="cs-field">
                      <span>Visit type</span>
                      <select
                        disabled={bookAppointmentMutation.isPending}
                        value={bookVisitType}
                        onChange={(e) =>
                          setBookVisitType(
                            e.target.value as
                              | "consultation"
                              | "follow_up"
                              | "dental_procedure"
                              | "review",
                          )
                        }
                      >
                        <option value="consultation">Consultation</option>
                        <option value="follow_up">Follow-Up</option>
                        <option value="dental_procedure">Dental Procedure</option>
                        <option value="review">Lab / Report Review</option>
                      </select>
                    </label>
                  </div>

                  <label className="cs-field">
                    <span>Reason for visit (optional)</span>
                    <input
                      maxLength={500}
                      placeholder="e.g., General check-up or blood report review"
                      disabled={bookAppointmentMutation.isPending}
                      value={bookNotes}
                      onChange={(e) => setBookNotes(e.target.value)}
                    />
                  </label>

                  {bookError && (
                    <ToastBanner
                      tone="error"
                      message={bookError}
                      onDismiss={() => setBookError(null)}
                    />
                  )}
                  {bookMessage && (
                    <ToastBanner
                      tone="info"
                      message={bookMessage}
                      onDismiss={() => setBookMessage(null)}
                    />
                  )}

                  <div>
                    <button
                      type="submit"
                      className="cs-btn cs-btn-primary"
                      disabled={bookAppointmentMutation.isPending || !bookClinicId || !bookDoctorId}
                    >
                      <ActionLabel pending={bookAppointmentMutation.isPending} idle="Book Appointment" busy="Booking..." />
                    </button>
                  </div>
                </DraftForm>
                )}

                <h3>Your Scheduled &amp; Past Appointments</h3>
                {records.appointments.length === 0 ? (
                  <EmptyState title="No appointments scheduled yet." description="Your upcoming and past appointments will appear here." />
                ) : (
                  <div className="cs-record-list">
                    {records.appointments.map((a) => (
                      <article key={a.id} className="cs-record-item">
                        <div className="cs-record-header">
                          <div>
                            <span
                              className={`cs-badge ${a.status === "cancelled" ? "cs-badge-warn" : ""}`}
                            >
                              {a.visit_type.replace("_", " ")} · {a.status}
                            </span>
                            <h4 style={{ margin: "0.35rem 0 0.15rem" }}>
                              {new Date(a.scheduled_start_at).toLocaleString()}
                            </h4>
                            <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                              {a.doctor_name} ({a.doctor_specialty}) · {a.clinic_name}, {a.clinic_city}
                            </div>
                          </div>
                          {a.status === "scheduled" && (
                            <button
                              type="button"
                              className="cs-btn cs-btn-quiet"
                              disabled={cancelAppointmentMutation.isPending}
                              onClick={() => cancelAppointmentMutation.mutate(a.id)}
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                        {a.notes && <p style={{ margin: "0.4rem 0 0" }}>{a.notes}</p>}
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {activeTab === "access" && accessLogsQuery.isLoading && <InlineSkeleton label="Loading access history..." />}
            {activeTab === "access" && accessLogsQuery.isError && !accessLogsQuery.data && (
              <LoadError retry={() => void accessLogsQuery.refetch()} />
            )}
            {activeTab === "access" && accessLogsQuery.data && (
              <section className="cs-card" data-testid="patient-access-transparency">
                <h2>{t("portal.accessLogsTitle")}</h2>
                <p className="cs-muted">{t("portal.accessLogsSubtitle")}</p>

                <h3 style={{ marginBottom: "0.5rem" }}>{t("portal.activeGrantsTitle")}</h3>
                {accessLogsQuery.data?.active_grants.length ? (
                  <ul className="cs-member-list">
                    {accessLogsQuery.data.active_grants.map((g) => (
                      <li key={g.grant_id} className="cs-member-row">
                        <div>
                          <strong>{g.doctor_name}</strong> ({g.doctor_specialty} —{" "}
                          {g.doctor_registration_number})
                          <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                            {g.clinic_name}, {g.clinic_city} · Expires{" "}
                            {new Date(g.expires_at).toLocaleString()}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="cs-btn cs-btn-danger"
                          disabled={revokeGrantMutation.isPending}
                          onClick={() => revokeGrantMutation.mutate(g.grant_id)}
                        >
                          {revokeGrantMutation.isPending
                            ? t("portal.revokingGrant")
                            : t("portal.revokeGrant")}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="cs-muted">{t("portal.noActiveGrants")}</p>
                )}

                <h3 style={{ marginBottom: "0.5rem", marginTop: "1rem" }}>
                  {t("portal.recentAccessTitle")}
                </h3>
                {accessLogsQuery.data?.access_logs.length ? (
                  <ul className="cs-member-list">
                    {accessLogsQuery.data.access_logs.map((entry) => (
                      <li key={entry.audit_id} className="cs-member-row">
                        <div>
                          <strong>{entry.doctor_name ?? "Verified Clinician"}</strong>{" "}
                          <span className="cs-contour-pill">{entry.action}</span>
                          <div className="cs-muted" style={{ fontSize: "0.85rem" }}>
                            {entry.clinic_name ?? "Participating Clinic"}
                            {entry.clinic_city ? `, ${entry.clinic_city}` : ""}
                          </div>
                        </div>
                        <span className="cs-muted" style={{ fontSize: "0.82rem" }}>
                          {new Date(entry.occurred_at).toLocaleString()}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="cs-muted">{t("portal.noAccessLogs")}</p>
                )}
              </section>
            )}

            {activeTab === "insurance" && <PatientInsurancePanel />}

            {activeTab === "family" && <PatientV3Panel />}

            {activeTab === "bills" && (
              <section className="cs-card" data-testid="patient-bills-section">
                <h2>Clinic Bills &amp; Printable Receipts (Read-Only)</h2>
                <p className="cs-muted">
                  Itemized GST-ready clinic invoices and payment receipts across your participating
                  clinics.
                </p>
                {billsQuery.isLoading ? (
                  <InlineSkeleton rows={2} label="Loading your clinic bills..." />
                ) : billsQuery.isError && !billsQuery.data ? (
                  <LoadError retry={() => void billsQuery.refetch()} />
                ) : !billsQuery.data || billsQuery.data.items.length === 0 ? (
                  <EmptyState
                    title="No clinic bills recorded yet"
                    description="Receipts issued at clinic reception desks will appear here for download or printing."
                  />
                ) : (
                  <div className="cs-record-list">
                    {billsQuery.data.items.map((bill) => (
                      <article key={bill.id} className="cs-record-item">
                        <div className="cs-record-header">
                          <div>
                            <span
                              className={`cs-badge ${
                                bill.payment_status === "paid"
                                  ? "cs-badge-success"
                                  : bill.payment_status === "void"
                                    ? "cs-badge-warn"
                                    : ""
                              }`}
                            >
                              {bill.payment_status.toUpperCase()}
                            </span>{" "}
                            <span className="cs-contour-pill">{bill.bill_number}</span>
                            <h3 style={{ margin: "0.35rem 0 0.1rem" }}>
                              {bill.clinic_name} · ₹{(bill.total_paise / 100).toFixed(2)}
                            </h3>
                            <div className="cs-muted" style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                              {bill.clinic_city} · Subtotal ₹{(bill.subtotal_paise / 100).toFixed(2)} ·
                              GST ₹{(bill.tax_paise / 100).toFixed(2)} ·{" "}
                              {new Date(bill.created_at).toLocaleDateString()}
                              {bill.void_reason ? ` · Voided: ${bill.void_reason}` : ""}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="cs-btn cs-btn-secondary"
                            onClick={() => printBillingReceiptSheet(bill)}
                          >
                            Print Receipt
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}
            </div>

            <section className="cs-card" data-testid="clinical-readonly-notice">
              <span className="cs-badge cs-badge-warn">Read-Only Policy</span>
              <h2>{t("portal.readOnlyClinicalTitle")}</h2>
              <p className="cs-muted">{t("portal.readOnlyClinicalBody")}</p>
            </section>
          </>
        ) : null}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
    </PortalShell>
  );
}
