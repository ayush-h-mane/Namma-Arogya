import { DraftForm } from "../components/DraftForm";
import { LoadError } from "../components/LoadError";
import { ActionLabel } from "../components/ActionLabel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { InlineSkeleton } from "../components/InlineSkeleton";
import { PaginationControls } from "../components/PaginationControls";
import { PortalShell } from "../components/PortalShell";
import { SelectionBar } from "../components/SelectionBar";
import { ToastBanner } from "../components/ToastBanner";
import { OwnerFinancialsPanel } from "../components/v3/OwnerFinancialsPanel";
import { ApiProblemError, authApi, ownerApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { useUrlTabState } from "../lib/navigationHistory";
import { printBillingReceiptSheet } from "../lib/printDocuments";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";
import { useDebounce } from "../lib/useDebounce";

interface OwnerPortalPageProps {
  securityChannel: SecurityChannelController;
}

type OwnerTab =
  | "roster"
  | "onboard_doctor"
  | "onboard_staff"
  | "add_facility"
  | "billing"
  | "financials";
type OwnerRoleFilter =
  | "all"
  | "doctor"
  | "nurse"
  | "pharmacist"
  | "receptionist"
  | "lab_technician"
  | "clinic_owner";

const OWNER_TABS: readonly OwnerTab[] = [
  "roster",
  "onboard_doctor",
  "onboard_staff",
  "add_facility",
  "billing",
  "financials",
];

export function OwnerPortalPage({ securityChannel }: OwnerPortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedClinicId, setSelectedClinicId] = useState<string>("");
  const [activeTab, setActiveTab] = useUrlTabState<OwnerTab>("roster", OWNER_TABS);
  const [roleFilter, setRoleFilter] = useState<OwnerRoleFilter>("all");
  const [rosterSearch, setRosterSearch] = useState("");
  const debouncedRosterSearch = useDebounce(rosterSearch, 250);
  const [rosterPage, setRosterPage] = useState(1);
  const [billsPage, setBillsPage] = useState(1);
  const [copiedLicense, setCopiedLicense] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Doctor onboarding state
  const [docName, setDocName] = useState("");
  const [docEmail, setDocEmail] = useState("");
  const [docPassword, setDocPassword] = useState("");
  const [docRegNo, setDocRegNo] = useState("");
  const [docDiscipline, setDocDiscipline] = useState<"medical" | "dental">("medical");
  const [docSpecialty, setDocSpecialty] = useState("General Medicine");

  // Staff onboarding state (Nurse, Pharmacist, Clinic Admin, Receptionist)
  const [staffName, setStaffName] = useState("");
  const [staffEmail, setStaffEmail] = useState("");
  const [staffPassword, setStaffPassword] = useState("");
  const [staffRole, setStaffRole] = useState<
    "nurse" | "pharmacist" | "clinic_admin" | "receptionist" | "lab_technician"
  >("nurse");
  const [staffLicense, setStaffLicense] = useState("");

  // Additional branch state
  const [facName, setFacName] = useState("");
  const [facType, setFacType] = useState<
    "clinic" | "hospital" | "dental_clinic" | "diagnostic_center"
  >("clinic");
  const [facLicense, setFacLicense] = useState("");
  const [facCity, setFacCity] = useState("Bengaluru");
  const [facState, setFacState] = useState("Karnataka");
  const [facAddress, setFacAddress] = useState("");
  const [facPhone, setFacPhone] = useState("");

  const facilitiesQuery = useQuery({
    queryKey: queryKeys.owner.facilities(),
    queryFn: ({ signal }) => ownerApi.listFacilities(signal),
    retry: false,
  });

  useEffect(() => {
    const first = facilitiesQuery.data?.items[0];
    if (first && !selectedClinicId) {
      setSelectedClinicId(first.clinic_id);
    }
  }, [facilitiesQuery.data, selectedClinicId]);

  const activeFacility =
    facilitiesQuery.data?.items.find((f) => f.clinic_id === selectedClinicId) ??
    facilitiesQuery.data?.items[0] ??
    null;

  const rosterQuery = useQuery({
    queryKey: queryKeys.owner.staff(activeFacility?.clinic_id ?? ""),
    queryFn: ({ signal }) => ownerApi.listStaff(activeFacility!.clinic_id, signal),
    enabled: Boolean(activeFacility?.clinic_id),
    retry: false,
  });

  const ownerBillsQuery = useQuery({
    queryKey: queryKeys.owner.bills(activeFacility?.clinic_id ?? ""),
    queryFn: ({ signal }) => ownerApi.listFacilityBills(activeFacility!.clinic_id, signal),
    enabled: Boolean(activeFacility?.clinic_id && activeTab === "billing"),
    retry: false,
  });

  const refreshFacilityData = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.owner.facilities() });
    if (activeFacility?.clinic_id) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.owner.staff(activeFacility.clinic_id),
      });
    }
  };

  const onboardDoctorMutation = useMutation({
    mutationFn: () =>
      ownerApi.onboardDoctor(activeFacility!.clinic_id, {
        full_name: docName.trim(),
        email: docEmail.trim(),
        initial_password: docPassword,
        registration_number: docRegNo.trim(),
        discipline: docDiscipline,
        specialty: docSpecialty.trim(),
      }),
    onSuccess: (member) => {
      setActionError(null);
      setFeedback(
        `Verified doctor ${member.full_name} (${member.registration_or_license}) onboarded to ${activeFacility?.name}.`,
      );
      setDocName("");
      setDocEmail("");
      setDocPassword("");
      setDocRegNo("");
      setActiveTab("roster");
      refreshFacilityData();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to onboard doctor.");
    },
  });

  const onboardStaffMutation = useMutation({
    mutationFn: () =>
      ownerApi.onboardStaff(activeFacility!.clinic_id, {
        full_name: staffName.trim(),
        email: staffEmail.trim(),
        initial_password: staffPassword,
        staff_role: staffRole,
        ...(staffLicense.trim() ? { license_number: staffLicense.trim() } : {}),
      }),
    onSuccess: (member) => {
      setActionError(null);
      setFeedback(`${member.full_name} onboarded as ${member.role_code.replace("_", " ")}.`);
      setStaffName("");
      setStaffEmail("");
      setStaffPassword("");
      setStaffLicense("");
      setActiveTab("roster");
      refreshFacilityData();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to onboard staff member.");
    },
  });

  const addFacilityMutation = useMutation({
    mutationFn: () =>
      ownerApi.createFacility({
        facility_name: facName.trim(),
        facility_type: facType,
        license_number: facLicense.trim(),
        city: facCity.trim(),
        state: facState.trim(),
        address_line: facAddress.trim(),
        facility_phone: facPhone.trim(),
      }),
    onSuccess: (created) => {
      setActionError(null);
      setFeedback(`Registered branch ${created.name} (${created.license_number}).`);
      setSelectedClinicId(created.clinic_id);
      setFacName("");
      setFacLicense("");
      setFacAddress("");
      setFacPhone("");
      setActiveTab("roster");
      refreshFacilityData();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to add facility branch.");
    },
  });

  const updateMemberMutation = useMutation({
    mutationFn: (payload: { membershipId: string; status: "active" | "suspended" | "revoked" }) =>
      ownerApi.updateMemberStatus(activeFacility!.clinic_id, payload.membershipId, payload.status),
    onMutate: async (payload) => {
      if (!activeFacility?.clinic_id) return undefined;
      const staffKey = queryKeys.owner.staff(activeFacility.clinic_id);
      await queryClient.cancelQueries({ queryKey: staffKey });
      const previous = queryClient.getQueryData<{ clinic_id: string; items: Array<{ membership_id: string; status: string }> }>(staffKey);
      if (previous) {
        queryClient.setQueryData(staffKey, {
          ...previous,
          items: previous.items.map((item) =>
            item.membership_id === payload.membershipId
              ? { ...item, status: payload.status }
              : item,
          ),
        });
      }
      return { previous, staffKey };
    },
    onSuccess: (updated) => {
      setActionError(null);
      setFeedback(`Updated ${updated.full_name} status to ${updated.status}.`);
      refreshFacilityData();
    },
    onError: (err, _payload, context) => {
      if (context?.previous && context.staffKey) {
        queryClient.setQueryData(context.staffKey, context.previous);
      }
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to update member status.");
    },
  });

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
      // Always clear local state
    } finally {
      clearAuthMemory();
      queryClient.clear();
      navigate("/login", { replace: true });
    }
  }

  const loadErr = facilitiesQuery.error instanceof ApiProblemError ? facilitiesQuery.error : null;
  const rosterItems = rosterQuery.data?.items ?? [];
  const filteredRoster = rosterItems.filter((m) => {
    if (roleFilter !== "all" && m.role_code !== roleFilter) return false;
    const q = debouncedRosterSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      m.full_name.toLowerCase().includes(q) ||
      (m.registration_or_license ?? "").toLowerCase().includes(q) ||
      (m.specialty ?? "").toLowerCase().includes(q)
    );
  });
  const ROSTER_PAGE_SIZE = 10;
  const pagedRoster = filteredRoster.slice(
    (rosterPage - 1) * ROSTER_PAGE_SIZE,
    rosterPage * ROSTER_PAGE_SIZE,
  );
  const BILLS_PAGE_SIZE = 10;
  const allOwnerBills = ownerBillsQuery.data?.bills ?? [];
  const pagedOwnerBills = allOwnerBills.slice(
    (billsPage - 1) * BILLS_PAGE_SIZE,
    billsPage * BILLS_PAGE_SIZE,
  );

  async function handleCopyLicense(license: string) {
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(license);
      setCopiedLicense(true);
      setTimeout(() => setCopiedLicense(false), 2000);
    } catch {
      setCopiedLicense(false);
    }
  }

  const ownerTabItems = [
    {
      id: "roster" as const,
      label: "Doctors & Staff Roster",
      badge: rosterQuery.data?.items.length ?? 0,
    },
    {
      id: "onboard_doctor" as const,
      label: "+ Onboard Verified Doctor",
      accent: "orange" as const,
    },
    {
      id: "onboard_staff" as const,
      label: "+ Onboard Nurse / Pharmacist / Staff",
    },
    { id: "add_facility" as const, label: "+ Register Another Branch" },
    { id: "billing" as const, label: "Billing & Revenue", accent: "orange" as const },
    { id: "financials" as const, label: "P&L & Payroll", accent: "orange" as const },
  ];

  return (
    <PortalShell
      themeClass="cs-owner-theme"
      badgeLabel={t("owner.badge")}
      subtitle={
        facilitiesQuery.data
          ? `${facilitiesQuery.data.owner.full_name} · Zero Patient PHI Access`
          : undefined
      }
      navLabel="Facility Administration Sections"
      sidebarTitle="Facility Admin"
      items={ownerTabItems}
      activeId={activeTab}
      onSelect={setActiveTab}
      onSignOut={() => void handleLogout(false)}
      onSignOutAll={() => void handleLogout(true)}
    >
        {facilitiesQuery.isLoading ? (
          <section className="cs-skeleton-card" role="status" aria-live="polite">
            <div className="cs-skeleton-block" style={{ width: 170, height: 14 }} />
            <div className="cs-skeleton-block" style={{ width: "54%", height: 28 }} />
            <div className="cs-skeleton-block" style={{ width: "80%", height: 14 }} />
            <p className="cs-muted" style={{ margin: "0.25rem 0 0" }}>
              Loading your registered clinics &amp; hospitals...
            </p>
          </section>
        ) : loadErr ? (
          <section className="cs-card" role="alert" data-testid="owner-portal-denied">
            <h2>Facility Owner Account Required</h2>
            <p className="cs-alert cs-alert-error">{loadErr.detail}</p>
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
        ) : facilitiesQuery.data ? (
          <>
            <section className="cs-card cs-patient-id-card" data-testid="owner-facility-overview">
              <div className="cs-section-header">
                <div>
                  <span className="cs-eyebrow">
                    Owner: {facilitiesQuery.data.owner.full_name} · Zero Patient PHI Access
                  </span>
                  <h1>{activeFacility?.name ?? "Your Facilities"}</h1>
                </div>
                {facilitiesQuery.data.items.length > 1 && (
                  <label className="cs-lang-picker">
                    <span>Selected Facility</span>
                    <select
                      value={activeFacility?.clinic_id ?? ""}
                      onChange={(e) => setSelectedClinicId(e.target.value)}
                    >
                      {facilitiesQuery.data.items.map((f) => (
                        <option key={f.clinic_id} value={f.clinic_id}>
                          {f.name} ({f.city})
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              {activeFacility && (
                <dl className="cs-meta-grid">
                  <div>
                    <dt>Clinical Establishment License</dt>
                    <dd className="cs-contour-pill" style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                      <span>{activeFacility.license_number ?? "Pending"}</span>
                      {activeFacility.license_number && (
                        <button
                          type="button"
                          className={`cs-btn cs-btn-quiet ${copiedLicense ? "cs-btn-copied" : ""}`}
                          style={{ minHeight: 26, padding: "0.15rem 0.5rem", fontSize: "0.75rem" }}
                          onClick={() => void handleCopyLicense(activeFacility.license_number!)}
                        >
                          {copiedLicense ? "Copied" : "Copy"}
                        </button>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Facility Type &amp; Code</dt>
                    <dd>
                      {activeFacility.facility_type.replace("_", " ")} · {activeFacility.clinic_code}
                    </dd>
                  </div>
                  <div>
                    <dt>Location &amp; Contact</dt>
                    <dd>
                      {activeFacility.city}, {activeFacility.state}
                      {activeFacility.contact_phone ? ` · ${activeFacility.contact_phone}` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt>Active Clinical Team</dt>
                    <dd>
                      {activeFacility.active_doctors_count} doctors ·{" "}
                      {activeFacility.active_staff_count} total members
                    </dd>
                  </div>
                </dl>
              )}
            </section>

            {feedback && (
              <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
            )}
            {actionError && (
              <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
            )}

            <div key={activeTab} className="cs-tab-panel">
            {activeTab === "roster" && activeFacility && (
              <section className="cs-card" data-testid="owner-roster-section">
                <h2>Doctors &amp; Staff at {activeFacility.name}</h2>
                <p className="cs-muted">
                  Suspending a doctor immediately terminates their active clinic session at this
                  facility. Every facility must keep at least one active clinic owner.
                </p>
                {rosterQuery.isLoading ? (
                  <InlineSkeleton rows={3} label="Loading staff roster..." />
                ) : rosterQuery.isError && !rosterQuery.data ? (
                  <LoadError retry={() => void rosterQuery.refetch()} />
                ) : (
                  <>
                    <div className="cs-filter-bar">
                      <SelectionBar
                        variant="orange"
                        ariaLabel="Filter roster by role"
                        value={roleFilter}
                        onChange={(roleKey) => {
                          setRoleFilter(roleKey);
                          setRosterPage(1);
                        }}
                        options={[
                          { id: "all", label: "All", badge: rosterItems.length },
                          { id: "doctor", label: "Doctors" },
                          { id: "nurse", label: "Nurses" },
                          { id: "pharmacist", label: "Pharmacists" },
                          { id: "receptionist", label: "Receptionists" },
                          { id: "lab_technician", label: "Lab Techs" },
                          { id: "clinic_owner", label: "Owners" },
                        ]}
                      />
                      <input
                        type="search"
                        className="cs-search-input"
                        aria-label="Search roster by name or license"
                        placeholder="Filter by name, license, or specialty..."
                        value={rosterSearch}
                        onChange={(e) => {
                          setRosterSearch(e.target.value);
                          setRosterPage(1);
                        }}
                      />
                    </div>

                    {filteredRoster.length === 0 ? (
                      <EmptyState
                        title="No matching team members"
                        description="Adjust the role filter or search query to see other facility staff."
                      />
                    ) : (
                      <ul className="cs-member-list">
                        {pagedRoster.map((m) => (
                      <li key={m.membership_id} className="cs-member-row">
                        <div>
                          <strong>{m.full_name}</strong>{" "}
                          <span className="cs-badge">{m.role_code.replace("_", " ")}</span>{" "}
                          <span
                            className={`cs-badge ${m.status !== "active" ? "cs-badge-warn" : ""}`}
                          >
                            {m.status}
                          </span>
                          <div className="cs-muted" style={{ fontSize: "0.84rem", marginTop: "0.2rem" }}>
                            {m.registration_or_license ? `Reg/License: ${m.registration_or_license}` : ""}
                            {m.specialty ? ` · ${m.specialty}` : ""}
                          </div>
                        </div>
                        {m.role_code !== "clinic_owner" && (
                          <div className="cs-action-row">
                            {m.status === "active" ? (
                              <button
                                type="button"
                                className="cs-btn cs-btn-quiet"
                                disabled={updateMemberMutation.isPending}
                                onClick={() =>
                                  updateMemberMutation.mutate({
                                    membershipId: m.membership_id,
                                    status: "suspended",
                                  })
                                }
                              >
                                Suspend Access
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="cs-btn cs-btn-secondary"
                                disabled={updateMemberMutation.isPending}
                                onClick={() =>
                                  updateMemberMutation.mutate({
                                    membershipId: m.membership_id,
                                    status: "active",
                                  })
                                }
                              >
                                Reactivate
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                      </ul>
                    )}
                    <PaginationControls
                      page={rosterPage}
                      pageSize={ROSTER_PAGE_SIZE}
                      total={filteredRoster.length}
                      onPageChange={setRosterPage}
                      label="team members"
                    />
                  </>
                )}
              </section>
            )}

            {activeTab === "onboard_doctor" && activeFacility && (
              <section className="cs-card">
                <h2>Onboard Verified Doctor to {activeFacility.name}</h2>
                <p className="cs-muted">
                  Provisions a verified Namma Arogya doctor account linked directly to this facility.
                  The doctor can immediately sign in through the Doctor Portal.
                </p>
                <DraftForm
                  draft="onboard-doctor" clinic={activeFacility?.clinic_id}
                  fields={{
                    docName: [docName, setDocName],
                    docRegNo: [docRegNo, setDocRegNo],
                    docEmail: [docEmail, setDocEmail],
                    docDiscipline: [docDiscipline, setDocDiscipline],
                    docSpecialty: [docSpecialty, setDocSpecialty],
                  }}
                  className="cs-form"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    onboardDoctorMutation.mutate();
                  }}
                >
                  <div className="cs-grid-2">
                    <label className="cs-field">
                      <span>Doctor full name</span>
                      <input
                        required
                        minLength={2}
                        placeholder="Dr. Kavitha Nair"
                        value={docName}
                        onChange={(e) => setDocName(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>KMC / DCI Registration Number</span>
                      <input
                        required
                        minLength={4}
                        placeholder="KMC-2026-44109"
                        value={docRegNo}
                        onChange={(e) => setDocRegNo(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Doctor email address</span>
                      <input
                        type="email"
                        required
                        value={docEmail}
                        onChange={(e) => setDocEmail(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Initial password (min 12 chars)</span>
                      <input
                        type="password"
                        required
                        minLength={12}
                        value={docPassword}
                        onChange={(e) => setDocPassword(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Discipline</span>
                      <select
                        value={docDiscipline}
                        onChange={(e) => setDocDiscipline(e.target.value as "medical" | "dental")}
                      >
                        <option value="medical">Medical</option>
                        <option value="dental">Dental</option>
                      </select>
                    </label>
                    <label className="cs-field">
                      <span>Specialty</span>
                      <input
                        required
                        minLength={2}
                        value={docSpecialty}
                        onChange={(e) => setDocSpecialty(e.target.value)}
                      />
                    </label>
                  </div>
                  <div>
                    <button
                      type="submit"
                      className="cs-btn cs-btn-primary"
                      disabled={onboardDoctorMutation.isPending}
                    >
                      <ActionLabel pending={onboardDoctorMutation.isPending} idle="Onboard Verified Doctor" busy="Onboarding..." />
                    </button>
                  </div>
                </DraftForm>
              </section>
            )}

            {activeTab === "onboard_staff" && activeFacility && (
              <section className="cs-card">
                <h2>Onboard Nurse, Pharmacist, or Clinic Staff</h2>
                <p className="cs-muted">
                  Provision clinic-scoped accounts for nurses, pharmacists, or clinic administrators.
                </p>
                <DraftForm
                  draft="onboard-staff" clinic={activeFacility?.clinic_id}
                  fields={{
                    staffName: [staffName, setStaffName],
                    staffRole: [staffRole, setStaffRole],
                    staffEmail: [staffEmail, setStaffEmail],
                    staffLicense: [staffLicense, setStaffLicense],
                  }}
                  className="cs-form"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    onboardStaffMutation.mutate();
                  }}
                >
                  <div className="cs-grid-2">
                    <label className="cs-field">
                      <span>Staff full name</span>
                      <input
                        required
                        minLength={2}
                        value={staffName}
                        onChange={(e) => setStaffName(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Role</span>
                      <select
                        value={staffRole}
                        onChange={(e) =>
                          setStaffRole(
                            e.target.value as
                              | "nurse"
                              | "pharmacist"
                              | "clinic_admin"
                              | "receptionist"
                              | "lab_technician",
                          )
                        }
                      >
                        <option value="nurse">Nurse</option>
                        <option value="pharmacist">Pharmacist / Chemist</option>
                        <option value="clinic_admin">Clinic Administrator</option>
                        <option value="receptionist">Receptionist</option>
                        <option value="lab_technician">Lab / Diagnostic Technician</option>
                      </select>
                    </label>
                    <label className="cs-field">
                      <span>Email address</span>
                      <input
                        type="email"
                        required
                        value={staffEmail}
                        onChange={(e) => setStaffEmail(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Initial password (min 12 chars)</span>
                      <input
                        type="password"
                        required
                        minLength={12}
                        value={staffPassword}
                        onChange={(e) => setStaffPassword(e.target.value)}
                      />
                    </label>
                  </div>
                  <label className="cs-field">
                    <span>Nursing / Pharmacy license number (optional)</span>
                    <input
                      maxLength={80}
                      placeholder="e.g., KNC-2026-8812 or KSPC-2026-1904"
                      value={staffLicense}
                      onChange={(e) => setStaffLicense(e.target.value)}
                    />
                  </label>
                  <div>
                    <button
                      type="submit"
                      className="cs-btn cs-btn-primary"
                      disabled={onboardStaffMutation.isPending}
                    >
                      <ActionLabel pending={onboardStaffMutation.isPending} idle="Onboard Staff Member" busy="Onboarding..." />
                    </button>
                  </div>
                </DraftForm>
              </section>
            )}

            {activeTab === "add_facility" && (
              <section className="cs-card">
                <h2>Register Another Clinic or Hospital Branch</h2>
                <DraftForm
                  draft="owner-facility"
                  fields={{
                    facName: [facName, setFacName],
                    facType: [facType, setFacType],
                    facLicense: [facLicense, setFacLicense],
                    facPhone: [facPhone, setFacPhone],
                    facCity: [facCity, setFacCity],
                    facState: [facState, setFacState],
                    facAddress: [facAddress, setFacAddress],
                  }}
                  className="cs-form"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    addFacilityMutation.mutate();
                  }}
                >
                  <div className="cs-grid-2">
                    <label className="cs-field">
                      <span>Facility name</span>
                      <input
                        required
                        minLength={3}
                        value={facName}
                        onChange={(e) => setFacName(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Facility type</span>
                      <select
                        value={facType}
                        onChange={(e) =>
                          setFacType(
                            e.target.value as
                              | "clinic"
                              | "hospital"
                              | "dental_clinic"
                              | "diagnostic_center",
                          )
                        }
                      >
                        <option value="clinic">Outpatient Clinic</option>
                        <option value="hospital">Hospital</option>
                        <option value="dental_clinic">Dental Clinic</option>
                        <option value="diagnostic_center">Diagnostic Center</option>
                      </select>
                    </label>
                    <label className="cs-field">
                      <span>Clinical Establishment License Number</span>
                      <input
                        required
                        minLength={4}
                        value={facLicense}
                        onChange={(e) => setFacLicense(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>Facility phone</span>
                      <input
                        type="tel"
                        required
                        minLength={10}
                        value={facPhone}
                        onChange={(e) => setFacPhone(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>City</span>
                      <input
                        required
                        minLength={2}
                        value={facCity}
                        onChange={(e) => setFacCity(e.target.value)}
                      />
                    </label>
                    <label className="cs-field">
                      <span>State</span>
                      <input
                        required
                        minLength={2}
                        value={facState}
                        onChange={(e) => setFacState(e.target.value)}
                      />
                    </label>
                  </div>
                  <label className="cs-field">
                    <span>Address</span>
                    <textarea
                      required
                      minLength={5}
                      rows={2}
                      value={facAddress}
                      onChange={(e) => setFacAddress(e.target.value)}
                    />
                  </label>
                  <div>
                    <button
                      type="submit"
                      className="cs-btn cs-btn-primary"
                      disabled={addFacilityMutation.isPending}
                    >
                      <ActionLabel pending={addFacilityMutation.isPending} idle="Register Facility Branch" busy="Registering..." />
                    </button>
                  </div>
                </DraftForm>
              </section>
            )}

            {activeTab === "billing" && activeFacility && (
              <section className="cs-card" data-testid="owner-billing-section">
                <h2>Billing &amp; Revenue Summary — {activeFacility.name}</h2>
                <p className="cs-muted">
                  Non-PHI itemized invoices and GST totals issued for this facility.
                </p>
                {ownerBillsQuery.isLoading ? (
                  <InlineSkeleton rows={3} label="Loading facility billing ledger..." />
                ) : ownerBillsQuery.isError && !ownerBillsQuery.data ? (
                  <LoadError retry={() => void ownerBillsQuery.refetch()} />
                ) : ownerBillsQuery.data ? (
                  <>
                    <div className="cs-kpi-grid" style={{ marginBottom: "1rem" }}>
                      <div className="cs-kpi-card">
                        <span className="cs-kpi-value">
                          ₹{(ownerBillsQuery.data.summary.collected_paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </span>
                        <span className="cs-kpi-label">
                          Collected Revenue ({ownerBillsQuery.data.summary.paid_count} paid)
                        </span>
                      </div>
                      <div className="cs-kpi-card">
                        <span className="cs-kpi-value">
                          ₹{(ownerBillsQuery.data.summary.unpaid_paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </span>
                        <span className="cs-kpi-label">
                          Unpaid Dues ({ownerBillsQuery.data.summary.unpaid_count})
                        </span>
                      </div>
                      <div className="cs-kpi-card">
                        <span className="cs-kpi-value">
                          ₹{(ownerBillsQuery.data.summary.tax_collected_paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </span>
                        <span className="cs-kpi-label">GST Collected</span>
                      </div>
                    </div>

                    {ownerBillsQuery.data.bills.length === 0 ? (
                      <EmptyState
                        title="No invoices recorded yet"
                        description="Bills issued by your clinic reception desk will appear here."
                      />
                    ) : (
                      <div className="cs-record-list">
                        {pagedOwnerBills.map((bill) => (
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
                                <h4 style={{ margin: "0.35rem 0 0.1rem" }}>
                                  {bill.patient_name} · ₹{(bill.total_paise / 100).toFixed(2)}
                                </h4>
                                <div className="cs-muted" style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                                  {bill.patient_namma_arogya_id} · {bill.items.length} item(s) ·{" "}
                                  {new Date(bill.created_at).toLocaleString()}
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
                    <PaginationControls
                      page={billsPage}
                      pageSize={BILLS_PAGE_SIZE}
                      total={allOwnerBills.length}
                      onPageChange={setBillsPage}
                      label="invoices"
                    />
                  </>
                ) : null}
              </section>
            )}

            {activeTab === "financials" && activeFacility && (
              <OwnerFinancialsPanel
                clinicId={activeFacility.clinic_id}
                clinicName={activeFacility.name}
                staffMembers={rosterItems.map((m) => ({
                  user_id: m.user_id,
                  full_name: m.full_name,
                  roleLabel: m.role_code,
                }))}
              />
            )}
            </div>
          </>
        ) : null}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
    </PortalShell>
  );
}
