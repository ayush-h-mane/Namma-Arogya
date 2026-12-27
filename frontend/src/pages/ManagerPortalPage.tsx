import { DraftForm } from "../components/DraftForm";
import { LoadError } from "../components/LoadError";
import { InlineSkeleton } from "../components/InlineSkeleton";
import { ActionLabel } from "../components/ActionLabel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { PortalShell } from "../components/PortalShell";
import { PortalSkeleton } from "../components/PortalSkeleton";
import { ToastBanner } from "../components/ToastBanner";
import { ApiProblemError, authApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { useUrlTabState } from "../lib/navigationHistory";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";
import {
  formatInrPaise,
  managerApi,
  rupeesToPaise,
  type BedStatus,
  type BedType,
  type ExpenseCategory,
  type LiveClinicActivityDTO,
  type ManagerOperationalReportDTO,
  type ShiftLabel,
  type ShiftStatus,
} from "../lib/v3ApiClient";

interface ManagerPortalPageProps {
  securityChannel: SecurityChannelController;
}

type ManagerTab = "overview" | "shifts" | "beds" | "payroll" | "expenses";

const MANAGER_TABS: readonly ManagerTab[] = [
  "overview",
  "shifts",
  "beds",
  "payroll",
  "expenses",
];

export function ManagerPortalPage({ securityChannel }: ManagerPortalPageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedClinicId, setSelectedClinicId] = useState("");
  const [activeTab, setActiveTab] = useUrlTabState<ManagerTab>("overview", MANAGER_TABS);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Shift form state
  const [shiftStaffId, setShiftStaffId] = useState("");
  const [shiftWard, setShiftWard] = useState("General OPD");
  const [shiftLabel, setShiftLabel] = useState<ShiftLabel>("morning");
  const [shiftDate, setShiftDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [shiftNotes, setShiftNotes] = useState("");

  // Bed form state
  const [bedWard, setBedWard] = useState("General Ward A");
  const [bedCode, setBedCode] = useState("");
  const [bedType, setBedType] = useState<BedType>("general");
  const [bedRateRupees, setBedRateRupees] = useState("1500");

  // Payroll form state
  const [payStaffId, setPayStaffId] = useState("");
  const [payPeriod, setPayPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [baseSalaryRupees, setBaseSalaryRupees] = useState("35000");
  const [allowancesRupees, setAllowancesRupees] = useState("3000");
  const [deductionsRupees, setDeductionsRupees] = useState("1500");
  const [payingPayrollId, setPayingPayrollId] = useState<string | null>(null);
  const [payRef, setPayRef] = useState("");

  // Expense form state
  const [expCategory, setExpCategory] = useState<ExpenseCategory>("supplies");
  const [expVendor, setExpVendor] = useState("");
  const [expDesc, setExpDesc] = useState("");
  const [expAmountRupees, setExpAmountRupees] = useState("");
  const [expDate, setExpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expRef, setExpRef] = useState("");

  const workspaceQuery = useQuery({
    queryKey: queryKeys.manager.workspace(selectedClinicId || undefined),
    queryFn: ({ signal }) => managerApi.getWorkspace(selectedClinicId || undefined, signal),
    retry: false,
  });

  useEffect(() => {
    const resolved =
      workspaceQuery.data?.selected_clinic_id ?? workspaceQuery.data?.clinics[0]?.clinic_id;
    if (resolved && !selectedClinicId) {
      setSelectedClinicId(resolved);
    }
  }, [workspaceQuery.data, selectedClinicId]);

  const activeClinicId =
    selectedClinicId || workspaceQuery.data?.selected_clinic_id || undefined;

  const staffQuery = useQuery({
    queryKey: queryKeys.manager.staff(activeClinicId),
    queryFn: ({ signal }) => managerApi.listStaff(activeClinicId, signal),
    enabled: Boolean(activeClinicId),
    retry: false,
  });

  const reportsQuery = useQuery({
    queryKey: queryKeys.manager.reports(activeClinicId),
    queryFn: ({ signal }) => managerApi.getReports(activeClinicId, signal),
    enabled: Boolean(activeClinicId && activeTab === "overview"),
    retry: false,
  });

  const shiftsQuery = useQuery({
    queryKey: queryKeys.manager.shifts(activeClinicId),
    queryFn: ({ signal }) => managerApi.listShifts(activeClinicId, signal),
    enabled: Boolean(activeClinicId && activeTab === "shifts"),
    retry: false,
  });

  const bedsQuery = useQuery({
    queryKey: queryKeys.manager.beds(activeClinicId),
    queryFn: ({ signal }) => managerApi.listBeds(activeClinicId, signal),
    enabled: Boolean(activeClinicId && activeTab === "beds"),
    retry: false,
  });

  const payrollQuery = useQuery({
    queryKey: queryKeys.manager.payroll(activeClinicId),
    queryFn: ({ signal }) => managerApi.listPayroll(activeClinicId, signal),
    enabled: Boolean(activeClinicId && activeTab === "payroll"),
    retry: false,
  });

  const expensesQuery = useQuery({
    queryKey: queryKeys.manager.expenses(activeClinicId),
    queryFn: ({ signal }) => managerApi.listExpenses(activeClinicId, signal),
    enabled: Boolean(activeClinicId && activeTab === "expenses"),
    retry: false,
  });

  const refreshManager = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.manager.all() });
  };

  const shiftMutation = useMutation({
    mutationFn: () =>
      managerApi.upsertShift({
        clinic_id: activeClinicId,
        staff_user_id: shiftStaffId,
        ward_or_department: shiftWard.trim(),
        shift_label: shiftLabel,
        shift_date: shiftDate,
        status: "scheduled",
        notes: shiftNotes.trim(),
      }),
    onSuccess: (s) => {
      setActionError(null);
      setFeedback(`Assigned ${s.shift_label} shift in ${s.ward_or_department} on ${s.shift_date}.`);
      setShiftNotes("");
      refreshManager();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to schedule shift.");
    },
  });

  const shiftStatusMutation = useMutation({
    mutationFn: (p: { id: string; status: ShiftStatus }) =>
      managerApi.updateShiftStatus(p.id, { clinic_id: activeClinicId, status: p.status }),
    onSuccess: (s) => {
      setActionError(null);
      setFeedback(`Shift for ${s.staff_name} updated to ${s.status.replace("_", " ")}.`);
      refreshManager();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to update shift.");
    },
  });

  const createBedMutation = useMutation({
    mutationFn: () =>
      managerApi.createBed({
        clinic_id: activeClinicId,
        ward_name: bedWard.trim(),
        bed_code: bedCode.trim(),
        bed_type: bedType,
        daily_rate_paise: rupeesToPaise(bedRateRupees),
      }),
    onSuccess: (b) => {
      setActionError(null);
      setFeedback(`Created bed ${b.bed_code} in ${b.ward_name}.`);
      setBedCode("");
      refreshManager();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to create bed.");
    },
  });

  const updateBedStatusMutation = useMutation({
    mutationFn: (p: { id: string; status: BedStatus }) =>
      managerApi.updateBedStatus(p.id, { clinic_id: activeClinicId, status: p.status }),
    onSuccess: (b) => {
      setActionError(null);
      setFeedback(`Bed ${b.bed_code} marked ${b.status}.`);
      refreshManager();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to update bed status.");
    },
  });

  const createPayrollMutation = useMutation({
    mutationFn: () =>
      managerApi.createPayroll({
        clinic_id: activeClinicId,
        staff_user_id: payStaffId,
        pay_period: payPeriod,
        base_salary_paise: rupeesToPaise(baseSalaryRupees),
        allowances_paise: rupeesToPaise(allowancesRupees),
        deductions_paise: rupeesToPaise(deductionsRupees),
      }),
    onSuccess: (pr) => {
      setActionError(null);
      setFeedback(`Created payroll entry for ${pr.staff_name} (${pr.pay_period}).`);
      refreshManager();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to create payroll entry.");
    },
  });

  const markPayrollPaidMutation = useMutation({
    mutationFn: (payrollId: string) =>
      managerApi.markPayrollPaid(payrollId, {
        clinic_id: activeClinicId,
        payment_reference: payRef.trim(),
      }),
    onSuccess: (pr) => {
      setActionError(null);
      setFeedback(`Payroll for ${pr.staff_name} marked paid (locked).`);
      setPayingPayrollId(null);
      setPayRef("");
      refreshManager();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to mark payroll paid.");
    },
  });

  const createExpenseMutation = useMutation({
    mutationFn: () =>
      managerApi.createExpense({
        clinic_id: activeClinicId,
        category: expCategory,
        vendor_name: expVendor.trim(),
        description: expDesc.trim(),
        amount_paise: rupeesToPaise(expAmountRupees),
        expense_date: expDate,
        receipt_reference: expRef.trim(),
      }),
    onSuccess: (ex) => {
      setActionError(null);
      setFeedback(`Recorded expense for ${ex.vendor_name} (${formatInrPaise(ex.amount_paise)}).`);
      setExpVendor("");
      setExpDesc("");
      setExpAmountRupees("");
      setExpRef("");
      refreshManager();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to record expense.");
    },
  });

  const reviewExpenseMutation = useMutation({
    mutationFn: (p: { id: string; decision: "approved" | "rejected" }) =>
      managerApi.reviewExpense(p.id, { clinic_id: activeClinicId, decision: p.decision }),
    onSuccess: (ex) => {
      setActionError(null);
      setFeedback(`Expense (${ex.vendor_name}) marked ${ex.status}.`);
      refreshManager();
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to review expense.");
    },
  });

  async function handleLogout(allDevices: boolean) {
    try {
      if (allDevices) await authApi.logoutAll();
      else await authApi.logout();
    } finally {
      clearAuthMemory();
      const ev = allDevices ? "LOGOUT_ALL" : "LOGOUT";
      securityChannel.broadcast(ev);
      await securityChannel.applyLocalEvent(ev);
      securityChannel.acknowledgeBarrier();
      navigate("/login?portal=manager", { replace: true });
    }
  }

  if (workspaceQuery.isLoading) {
    return (
      <PortalSkeleton
        label="Loading Hospital / Clinic Manager Portal..."
        themeClass="cs-manager-theme"
      />
    );
  }

  if (workspaceQuery.isError) {
    const err = workspaceQuery.error;
    return (
      <main className="cs-auth-layout cs-manager-theme">
        <section className="cs-card cs-auth-card">
          <span className="cs-badge">{t("manager.badge")}</span>
          <h1>Manager Access Required</h1>
          <p className="cs-alert cs-alert-error" role="alert">
            {err instanceof ApiProblemError
              ? err.detail
              : "Sign in with a facility-verified Hospital / Clinic Manager account."}
          </p>
          <button
            type="button"
            className="cs-btn cs-btn-secondary"
            onClick={() => void handleLogout(false)}
          >
            Return to Sign In
          </button>
        </section>
      </main>
    );
  }

  const ws = workspaceQuery.data!;
  const live = ws.live_activity as LiveClinicActivityDTO | null;
  const report =
    reportsQuery.data && "total_appointments_30d" in reportsQuery.data
      ? (reportsQuery.data as ManagerOperationalReportDTO)
      : null;
  const staffList = staffQuery.data?.items ?? [];

  return (
    <PortalShell
      themeClass="cs-manager-theme"
      badgeLabel={t("manager.badge")}
      subtitle={`${ws.manager.full_name} · Zero-PHI Operations`}
      navLabel="Manager Portal Tabs"
      sidebarTitle="Hospital Ops"
      activeId={activeTab}
      onSelect={setActiveTab}
      items={[
        { id: "overview", label: "Live Operations" },
        { id: "shifts", label: "Staff & Shifts", accent: "orange" },
        { id: "beds", label: "Wards & Beds" },
        { id: "payroll", label: "Payroll", accent: "orange" },
        { id: "expenses", label: "Expenses", accent: "orange" },
      ]}
      onSignOut={() => void handleLogout(false)}
      onSignOutAll={() => void handleLogout(true)}
    >
        <section className="cs-card" data-testid="manager-overview-card">
          <div className="cs-record-header">
            <div>
              <h1 style={{ margin: 0 }}>Facility Operations Desk</h1>
              <p className="cs-muted" style={{ margin: "0.2rem 0 0" }}>
                Real-time clinic staffing, ward bed capacity, payroll, and operating expenses (zero
                individual patient PHI).
              </p>
            </div>
            {ws.clinics.length > 0 && (
              <label className="cs-field" htmlFor="manager-clinic-select" style={{ minWidth: 0, width: "100%", maxWidth: 280 }}>
                <span>Active Facility</span>
                <select
                  id="manager-clinic-select"
                  value={activeClinicId ?? ""}
                  onChange={(e) => setSelectedClinicId(e.target.value)}
                >
                  {ws.clinics.map((c) => (
                    <option key={c.clinic_id} value={c.clinic_id}>
                      {c.clinic_name} ({c.city})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </section>

        {feedback && (
          <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
        )}
        {actionError && (
          <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
        )}

        {activeTab === "overview" && (
          <div style={{ display: "grid", gap: "1.2rem" }}>
            <section className="cs-card" data-testid="manager-live-kpis">
              <h2>Live Clinic Activity</h2>
              {!live ? (
                <EmptyState
                  title="No clinic activity available"
                  description="Assign an active facility to view live operational counters."
                />
              ) : (
                <div className="cs-kpi-grid">
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Active Doctors</span>
                    <span className="cs-kpi-value">{live.active_doctors_count}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">On-Duty Staff</span>
                    <span className="cs-kpi-value">{live.on_duty_staff_count}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Waiting Queue</span>
                    <span className="cs-kpi-value">{live.waiting_queue_count}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Today Appointments</span>
                    <span className="cs-kpi-value">{live.today_appointments_count}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Available / Occupied Beds</span>
                    <span className="cs-kpi-value">
                      {live.available_beds_count} / {live.occupied_beds_count}
                    </span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Active Admissions</span>
                    <span className="cs-kpi-value">{live.active_admissions_count}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Pending / Overdue Tasks</span>
                    <span className="cs-kpi-value">
                      {live.pending_nurse_tasks_count} / {live.overdue_nurse_tasks_count}
                    </span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Open Escalations</span>
                    <span className="cs-kpi-value">{live.open_escalations_count}</span>
                  </div>
                </div>
              )}
            </section>

            <section className="cs-card">
              <h2>30-Day Operational Volume</h2>
              {report ? (
                <div className="cs-kpi-grid">
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Total Appointments</span>
                    <span className="cs-kpi-value">{report.total_appointments_30d}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Completed Visits</span>
                    <span className="cs-kpi-value">{report.completed_appointments_30d}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Walk-In Visits</span>
                    <span className="cs-kpi-value">{report.walk_ins_30d}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Finalized Encounters</span>
                    <span className="cs-kpi-value">{report.encounters_finalized_30d}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Completed Lab Orders</span>
                    <span className="cs-kpi-value">{report.lab_orders_completed_30d}</span>
                  </div>
                  <div className="cs-kpi-card">
                    <span className="cs-kpi-label">Inpatient Admissions</span>
                    <span className="cs-kpi-value">{report.admissions_30d}</span>
                  </div>
                </div>
              ) : (
                reportsQuery.isLoading ? <InlineSkeleton label="Loading operational metrics..." /> :
                reportsQuery.isError ? <LoadError retry={() => void reportsQuery.refetch()} /> :
                <EmptyState title="No metrics available" description="Select an active clinic to see its operational report." />
              )}
            </section>
          </div>
        )}

        {activeTab === "shifts" && (
          <div style={{ display: "grid", gap: "1.2rem" }}>
            <section className="cs-card">
              <h2>Schedule Staff Shift</h2>
              <DraftForm
                draft="shift" clinic={activeClinicId}
                fields={{
                  shiftStaffId: [shiftStaffId, setShiftStaffId],
                  shiftWard: [shiftWard, setShiftWard],
                  shiftLabel: [shiftLabel, setShiftLabel],
                  shiftDate: [shiftDate, setShiftDate],
                  shiftNotes: [shiftNotes, setShiftNotes],
                }}
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  shiftMutation.mutate();
                }}
                className="cs-form"
              >
                <div className="cs-grid-2">
                  <label className="cs-field" htmlFor="mgr-shift-staff">
                    <span>Staff member</span>
                    <select
                      id="mgr-shift-staff"
                      required
                      value={shiftStaffId}
                      onChange={(e) => setShiftStaffId(e.target.value)}
                    >
                      <option value="">Select staff member...</option>
                      {staffList.map((st) => (
                        <option key={st.membership_id} value={st.user_id}>
                          {st.full_name} ({st.role_code})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="cs-field" htmlFor="mgr-shift-ward">
                    <span>Ward or department</span>
                    <input
                      id="mgr-shift-ward"
                      required
                      minLength={2}
                      value={shiftWard}
                      onChange={(e) => setShiftWard(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="mgr-shift-label">
                    <span>Shift</span>
                    <select
                      id="mgr-shift-label"
                      value={shiftLabel}
                      onChange={(e) => setShiftLabel(e.target.value as ShiftLabel)}
                    >
                      <option value="morning">Morning</option>
                      <option value="evening">Evening</option>
                      <option value="night">Night</option>
                      <option value="general">General</option>
                    </select>
                  </label>
                  <label className="cs-field" htmlFor="mgr-shift-date">
                    <span>Shift date</span>
                    <input
                      id="mgr-shift-date"
                      type="date"
                      required
                      value={shiftDate}
                      onChange={(e) => setShiftDate(e.target.value)}
                    />
                  </label>
                </div>
                <label className="cs-field" htmlFor="mgr-shift-notes">
                  <span>Roster notes (optional)</span>
                  <input
                    id="mgr-shift-notes"
                    value={shiftNotes}
                    onChange={(e) => setShiftNotes(e.target.value)}
                  />
                </label>
                <button
                  type="submit"
                  className="cs-btn cs-btn-primary"
                  disabled={shiftMutation.isPending}
                >
                  <ActionLabel pending={shiftMutation.isPending} idle="Assign Shift" busy="Saving shift..." />
                </button>
              </DraftForm>
            </section>

            <section className="cs-card">
              <h2>Shift Roster ({shiftsQuery.data?.items.length ?? 0})</h2>
              {shiftsQuery.isLoading ? (
                <InlineSkeleton label="Loading records..." />
              ) : shiftsQuery.isError && !shiftsQuery.data ? (
                <LoadError retry={() => void shiftsQuery.refetch()} />
              ) : (shiftsQuery.data?.items ?? []).length === 0 ? (
                <EmptyState
                  title="No shifts scheduled"
                  description="Assign your facility doctors, nurses, and front-desk staff using the form above."
                />
              ) : (
                <div className="cs-record-list">
                  {shiftsQuery.data!.items.map((sh) => (
                    <article key={sh.id} className="cs-record-item">
                      <div className="cs-record-header">
                        <div>
                          <strong>{sh.staff_name}</strong>{" "}
                          <span className="cs-contour-pill">{sh.role_code}</span>
                          <div className="cs-muted" style={{ fontSize: "0.86rem" }}>
                            {sh.shift_date} · {sh.shift_label} · {sh.ward_or_department}
                          </div>
                        </div>
                        <span className="cs-status-pill">{sh.status.replace("_", " ")}</span>
                      </div>
                      <div className="cs-action-row" style={{ marginTop: "0.5rem" }}>
                        {sh.status === "scheduled" && (
                          <button
                            type="button"
                            className="cs-btn cs-btn-secondary"
                            onClick={() =>
                              shiftStatusMutation.mutate({ id: sh.id, status: "on_duty" })
                            }
                          >
                            Mark On Duty
                          </button>
                        )}
                        {sh.status === "on_duty" && (
                          <button
                            type="button"
                            className="cs-btn cs-btn-secondary"
                            onClick={() =>
                              shiftStatusMutation.mutate({ id: sh.id, status: "completed" })
                            }
                          >
                            Complete Shift
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === "beds" && (
          <div style={{ display: "grid", gap: "1.2rem" }}>
            <section className="cs-card">
              <h2>Register Ward Bed</h2>
              <DraftForm
                draft="bed" clinic={activeClinicId}
                fields={{
                  bedWard: [bedWard, setBedWard],
                  bedCode: [bedCode, setBedCode],
                  bedType: [bedType, setBedType],
                  bedRateRupees: [bedRateRupees, setBedRateRupees],
                }}
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  createBedMutation.mutate();
                }}
                className="cs-form"
              >
                <div className="cs-grid-2">
                  <label className="cs-field" htmlFor="mgr-bed-ward">
                    <span>Ward name</span>
                    <input
                      id="mgr-bed-ward"
                      required
                      minLength={2}
                      value={bedWard}
                      onChange={(e) => setBedWard(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="mgr-bed-code">
                    <span>Bed code</span>
                    <input
                      id="mgr-bed-code"
                      required
                      placeholder="WARD-A-01"
                      value={bedCode}
                      onChange={(e) => setBedCode(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="mgr-bed-type">
                    <span>Bed type</span>
                    <select
                      id="mgr-bed-type"
                      value={bedType}
                      onChange={(e) => setBedType(e.target.value as BedType)}
                    >
                      <option value="general">General</option>
                      <option value="semi_private">Semi-Private</option>
                      <option value="private">Private</option>
                      <option value="icu">ICU</option>
                      <option value="emergency">Emergency</option>
                      <option value="maternity">Maternity</option>
                      <option value="pediatric">Pediatric</option>
                    </select>
                  </label>
                  <label className="cs-field" htmlFor="mgr-bed-rate">
                    <span>Daily rate (INR)</span>
                    <input
                      id="mgr-bed-rate"
                      type="number"
                      min="0"
                      value={bedRateRupees}
                      onChange={(e) => setBedRateRupees(e.target.value)}
                    />
                  </label>
                </div>
                <button
                  type="submit"
                  className="cs-btn cs-btn-primary"
                  disabled={createBedMutation.isPending}
                >
                  <ActionLabel pending={createBedMutation.isPending} idle="Add Bed" busy="Adding bed..." />
                </button>
              </DraftForm>
            </section>

            <section className="cs-card">
              <h2>Ward Beds ({bedsQuery.data?.items.length ?? 0})</h2>
              {bedsQuery.isLoading ? (
                <InlineSkeleton label="Loading records..." />
              ) : bedsQuery.isError && !bedsQuery.data ? (
                <LoadError retry={() => void bedsQuery.refetch()} />
              ) : (bedsQuery.data?.items ?? []).length === 0 ? (
                <EmptyState
                  title="No beds configured yet"
                  description="Add ward beds above so doctors can assign inpatient admissions."
                />
              ) : (
                <div className="cs-record-list">
                  {bedsQuery.data!.items.map((bed) => (
                    <article key={bed.id} className="cs-record-item">
                      <div className="cs-record-header">
                        <div>
                          <strong>{bed.bed_code}</strong> · {bed.ward_name}{" "}
                          <span className="cs-contour-pill">{bed.bed_type}</span>
                          <div className="cs-muted" style={{ fontSize: "0.86rem" }}>
                            Rate: {formatInrPaise(bed.daily_rate_paise)}/day
                          </div>
                        </div>
                        <span
                          className={`cs-status-pill ${
                            bed.status === "available"
                              ? "cs-status-pill-ok"
                              : bed.status === "occupied"
                                ? "cs-status-pill-warn"
                                : ""
                          }`}
                        >
                          {bed.status}
                        </span>
                      </div>
                      <div className="cs-action-row" style={{ marginTop: "0.45rem" }}>
                        {bed.status !== "available" && (
                          <button
                            type="button"
                            className="cs-btn cs-btn-quiet"
                            onClick={() =>
                              updateBedStatusMutation.mutate({ id: bed.id, status: "available" })
                            }
                          >
                            Mark Available
                          </button>
                        )}
                        {bed.status !== "maintenance" && (
                          <button
                            type="button"
                            className="cs-btn cs-btn-quiet"
                            onClick={() =>
                              updateBedStatusMutation.mutate({ id: bed.id, status: "maintenance" })
                            }
                          >
                            Maintenance
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === "payroll" && (
          <div style={{ display: "grid", gap: "1.2rem" }}>
            <section className="cs-card">
              <h2>Create Staff Payroll Entry</h2>
              <DraftForm
                draft="payroll" clinic={activeClinicId}
                fields={{
                  payStaffId: [payStaffId, setPayStaffId],
                  payPeriod: [payPeriod, setPayPeriod],
                  baseSalaryRupees: [baseSalaryRupees, setBaseSalaryRupees],
                  allowancesRupees: [allowancesRupees, setAllowancesRupees],
                  deductionsRupees: [deductionsRupees, setDeductionsRupees],
                }}
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  createPayrollMutation.mutate();
                }}
                className="cs-form"
              >
                <div className="cs-grid-2">
                  <label className="cs-field" htmlFor="mgr-pay-staff">
                    <span>Staff member</span>
                    <select
                      id="mgr-pay-staff"
                      required
                      value={payStaffId}
                      onChange={(e) => setPayStaffId(e.target.value)}
                    >
                      <option value="">Select staff member...</option>
                      {staffList.map((st) => (
                        <option key={st.membership_id} value={st.user_id}>
                          {st.full_name} ({st.role_code})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="cs-field" htmlFor="mgr-pay-period">
                    <span>Pay period (YYYY-MM)</span>
                    <input
                      id="mgr-pay-period"
                      required
                      pattern="\d{4}-\d{2}"
                      value={payPeriod}
                      onChange={(e) => setPayPeriod(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="mgr-pay-base">
                    <span>Base salary (INR)</span>
                    <input
                      id="mgr-pay-base"
                      type="number"
                      min="0"
                      required
                      value={baseSalaryRupees}
                      onChange={(e) => setBaseSalaryRupees(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="mgr-pay-allow">
                    <span>Allowances (INR)</span>
                    <input
                      id="mgr-pay-allow"
                      type="number"
                      min="0"
                      value={allowancesRupees}
                      onChange={(e) => setAllowancesRupees(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="mgr-pay-deduct">
                    <span>Deductions (INR)</span>
                    <input
                      id="mgr-pay-deduct"
                      type="number"
                      min="0"
                      value={deductionsRupees}
                      onChange={(e) => setDeductionsRupees(e.target.value)}
                    />
                  </label>
                </div>
                <button
                  type="submit"
                  className="cs-btn cs-btn-primary"
                  disabled={createPayrollMutation.isPending}
                >
                  <ActionLabel pending={createPayrollMutation.isPending} idle="Create Payroll Record" busy="Creating..." />
                </button>
              </DraftForm>
            </section>

            <section className="cs-card">
              <h2>Payroll Ledger</h2>
              {payrollQuery.isLoading ? (
                <InlineSkeleton label="Loading records..." />
              ) : payrollQuery.isError && !payrollQuery.data ? (
                <LoadError retry={() => void payrollQuery.refetch()} />
              ) : (payrollQuery.data?.items ?? []).length === 0 ? (
                <EmptyState
                  title="No payroll entries recorded"
                  description="Create monthly payroll records for facility staff above."
                />
              ) : (
                <div className="cs-record-list">
                  {payrollQuery.data!.items.map((pr) => (
                    <article key={pr.id} className="cs-record-item">
                      <div className="cs-record-header">
                        <div>
                          <strong>{pr.staff_name}</strong> ({pr.role_code}) ·{" "}
                          <span className="cs-contour-pill">{pr.pay_period}</span>
                          <div className="cs-muted" style={{ fontSize: "0.86rem" }}>
                            Net Pay: <strong>{formatInrPaise(pr.net_pay_paise)}</strong>{" "}
                            {pr.payment_reference ? `· Ref: ${pr.payment_reference}` : ""}
                          </div>
                        </div>
                        <span
                          className={`cs-status-pill ${
                            pr.status === "paid" ? "cs-status-pill-ok" : "cs-status-pill-warn"
                          }`}
                        >
                          {pr.status}
                        </span>
                      </div>
                      {pr.status === "pending" && payingPayrollId !== pr.id && (
                        <button
                          type="button"
                          className="cs-btn cs-btn-secondary"
                          onClick={() => {
                            setPayingPayrollId(pr.id);
                            setPayRef("");
                          }}
                        >
                          Mark Paid
                        </button>
                      )}
                      {payingPayrollId === pr.id && (
                        <DraftForm
                          draft="salary" clinic={activeClinicId} context={pr.id}
                          fields={{
                            payRef: [payRef, setPayRef],
                          }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            markPayrollPaidMutation.mutate(pr.id);
                          }}
                          className="cs-inline-form"
                          style={{ marginTop: "0.6rem" }}
                        >
                          <input
                            required
                            minLength={3}
                            placeholder="Bank / NEFT reference"
                            value={payRef}
                            onChange={(e) => setPayRef(e.target.value)}
                          />
                          <button type="submit" className="cs-btn cs-btn-primary">
                            Confirm Payment
                          </button>
                          <button
                            type="button"
                            className="cs-btn cs-btn-quiet"
                            onClick={() => setPayingPayrollId(null)}
                          >
                            Cancel
                          </button>
                        </DraftForm>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === "expenses" && (
          <div style={{ display: "grid", gap: "1.2rem" }}>
            <section className="cs-card">
              <h2>Record Hospital Expense</h2>
              <DraftForm
                draft="expense" clinic={activeClinicId}
                fields={{
                  expCategory: [expCategory, setExpCategory],
                  expVendor: [expVendor, setExpVendor],
                  expAmountRupees: [expAmountRupees, setExpAmountRupees],
                  expDate: [expDate, setExpDate],
                  expDesc: [expDesc, setExpDesc],
                  expRef: [expRef, setExpRef],
                }}
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  createExpenseMutation.mutate();
                }}
                className="cs-form"
              >
                <div className="cs-grid-2">
                  <label className="cs-field" htmlFor="mgr-exp-cat">
                    <span>Category</span>
                    <select
                      id="mgr-exp-cat"
                      value={expCategory}
                      onChange={(e) => setExpCategory(e.target.value as ExpenseCategory)}
                    >
                      <option value="supplies">Medical Supplies</option>
                      <option value="utilities">Utilities</option>
                      <option value="equipment">Equipment</option>
                      <option value="rent">Facility Rent</option>
                      <option value="maintenance">Maintenance</option>
                      <option value="other">Other</option>
                    </select>
                  </label>
                  <label className="cs-field" htmlFor="mgr-exp-vendor">
                    <span>Vendor name</span>
                    <input
                      id="mgr-exp-vendor"
                      required
                      minLength={2}
                      value={expVendor}
                      onChange={(e) => setExpVendor(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="mgr-exp-amount">
                    <span>Amount (INR)</span>
                    <input
                      id="mgr-exp-amount"
                      type="number"
                      min="1"
                      required
                      value={expAmountRupees}
                      onChange={(e) => setExpAmountRupees(e.target.value)}
                    />
                  </label>
                  <label className="cs-field" htmlFor="mgr-exp-date">
                    <span>Expense date</span>
                    <input
                      id="mgr-exp-date"
                      type="date"
                      required
                      value={expDate}
                      onChange={(e) => setExpDate(e.target.value)}
                    />
                  </label>
                </div>
                <label className="cs-field" htmlFor="mgr-exp-desc">
                  <span>Description</span>
                  <input
                    id="mgr-exp-desc"
                    required
                    minLength={3}
                    value={expDesc}
                    onChange={(e) => setExpDesc(e.target.value)}
                  />
                </label>
                <label className="cs-field" htmlFor="mgr-exp-ref">
                  <span>Receipt reference (optional)</span>
                  <input
                    id="mgr-exp-ref"
                    value={expRef}
                    onChange={(e) => setExpRef(e.target.value)}
                  />
                </label>
                <button
                  type="submit"
                  className="cs-btn cs-btn-primary"
                  disabled={createExpenseMutation.isPending}
                >
                  <ActionLabel pending={createExpenseMutation.isPending} idle="Record Expense" busy="Recording..." />
                </button>
              </DraftForm>
            </section>

            <section className="cs-card">
              <h2>Expense Ledger</h2>
              {expensesQuery.isLoading ? (
                <InlineSkeleton label="Loading records..." />
              ) : expensesQuery.isError && !expensesQuery.data ? (
                <LoadError retry={() => void expensesQuery.refetch()} />
              ) : (expensesQuery.data?.items ?? []).length === 0 ? (
                <EmptyState
                  title="No expenses logged"
                  description="Record operational bills, supplies, or utility costs above."
                />
              ) : (
                <div className="cs-record-list">
                  {expensesQuery.data!.items.map((ex) => (
                    <article key={ex.id} className="cs-record-item">
                      <div className="cs-record-header">
                        <div>
                          <strong>{ex.vendor_name}</strong> · {ex.category} ·{" "}
                          <strong>{formatInrPaise(ex.amount_paise)}</strong>
                          <div className="cs-muted" style={{ fontSize: "0.86rem" }}>
                            {ex.expense_date} · {ex.description}
                          </div>
                        </div>
                        <span
                          className={`cs-status-pill ${
                            ex.status === "approved"
                              ? "cs-status-pill-ok"
                              : ex.status === "rejected"
                                ? "cs-status-pill-danger"
                                : "cs-status-pill-warn"
                          }`}
                        >
                          {ex.status}
                        </span>
                      </div>
                      {ex.status === "recorded" && (
                        <div className="cs-action-row" style={{ marginTop: "0.45rem" }}>
                          <button
                            type="button"
                            className="cs-btn cs-btn-secondary"
                            onClick={() =>
                              reviewExpenseMutation.mutate({ id: ex.id, decision: "approved" })
                            }
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="cs-btn cs-btn-quiet"
                            onClick={() =>
                              reviewExpenseMutation.mutate({ id: ex.id, decision: "rejected" })
                            }
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
    </PortalShell>
  );
}
