import { PatientIdQrCard } from "../components/PatientIdQrCard";
import { DraftForm } from "../components/DraftForm";
import { LoadError } from "../components/LoadError";
import { ActionLabel } from "../components/ActionLabel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router-dom";

import { EmptyState } from "../components/EmptyState";
import { InlineSkeleton } from "../components/InlineSkeleton";
import { PortalShell } from "../components/PortalShell";
import { ToastBanner } from "../components/ToastBanner";
import { VitalsCards } from "../components/VitalsCards";
import { DoctorInsurancePanel } from "../components/v3/DoctorInsurancePanel";
import { DoctorV3OpsPanel } from "../components/v3/DoctorV3OpsPanel";
import {
  ApiProblemError,
  authApi,
  doctorApi,
  type AllowedReportMime,
  type DoctorPatientHeader,
} from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { useUrlTabState } from "../lib/navigationHistory";
import { printHealthSummarySheet, printPrescriptionSheet } from "../lib/printDocuments";
import { queryKeys } from "../lib/queryKeys";
import type { SecurityChannelController } from "../lib/securityChannel";

interface DoctorPortalPageProps {
  securityChannel: SecurityChannelController;
}

type DoctorTab =
  | "timeline"
  | "encounter"
  | "history"
  | "reports"
  | "appointments"
  | "nursing"
  | "insurance"
  | "v3ops";

const DOCTOR_TABS: readonly DoctorTab[] = [
  "timeline",
  "encounter",
  "history",
  "reports",
  "appointments",
  "nursing",
  "insurance",
  "v3ops",
];

export function DoctorPortalPage({ securityChannel }: DoctorPortalPageProps) {
  const { t } = useTranslation();
  const { clinicSlug = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [lookupInput, setLookupInput] = useState("");
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [activePatient, setActivePatient] = useState<DoctorPatientHeader | null>(null);
  const [activeTab, setActiveTab] = useUrlTabState<DoctorTab>("timeline", DOCTOR_TABS);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // New encounter form state
  const [discipline, setDiscipline] = useState<"medical" | "dental">("medical");
  const [chiefComplaint, setChiefComplaint] = useState("");
  const [examAnalysis, setExamAnalysis] = useState("");
  const [privateNotes, setPrivateNotes] = useState("");
  const [finalizeImmediately, setFinalizeImmediately] = useState(false);

  // Inline prescription form state (bound to a selected encounter ID)
  const [rxEncounterId, setRxEncounterId] = useState<string | null>(null);
  const [medName, setMedName] = useState("");
  const [medDosage, setMedDosage] = useState("");
  const [medFreq, setMedFreq] = useState("");
  const [medDuration, setMedDuration] = useState("");
  const [medInstructions, setMedInstructions] = useState("");
  const [rxNotes, setRxNotes] = useState("");

  // Inline addendum form state (for own finalized records only per OD-08 Option A)
  const [addendumTarget, setAddendumTarget] = useState<{
    type: "encounter" | "prescription" | "history_entry";
    id: string;
  } | null>(null);
  const [addendumReason, setAddendumReason] = useState("");
  const [addendumText, setAddendumText] = useState("");

  // New history/surgery entry state
  const [histCategory, setHistCategory] = useState<
    "allergy" | "medical_condition" | "dental_history" | "surgery"
  >("medical_condition");
  const [histTitle, setHistTitle] = useState("");
  const [histStatus, setHistStatus] = useState<"active" | "resolved" | "completed">("active");
  const [histDetails, setHistDetails] = useState("");

  // New follow-up appointment state
  const [apptStart, setApptStart] = useState("");
  const [apptVisitType, setApptVisitType] = useState<
    "consultation" | "follow_up" | "dental_procedure" | "review"
  >("follow_up");
  const [apptNotes, setApptNotes] = useState("");

  // Slice 5: Diagnostic report 2-phase upload & soft-retraction state
  const [repEncounterId, setRepEncounterId] = useState("");
  const [repTitle, setRepTitle] = useState("");
  const [repCategory, setRepCategory] = useState<
    "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other"
  >("lab");
  const [repFile, setRepFile] = useState<File | null>(null);
  const [retractReportId, setRetractReportId] = useState<string | null>(null);
  const [retractReason, setRetractReason] = useState("");

  // Track C Module 2: Assign nurse care task state
  const [taskTitle, setTaskTitle] = useState("");
  const [taskType, setTaskType] = useState<
    "vitals" | "medication_admin" | "dressing" | "sample_collection" | "observation" | "follow_up"
  >("vitals");
  const [taskPriority, setTaskPriority] = useState<"routine" | "urgent">("routine");
  const [taskInstructions, setTaskInstructions] = useState("");

  // Track C Module 5: Clinic diagnostic / lab order state
  const [labEncounterId, setLabEncounterId] = useState("");
  const [labTestName, setLabTestName] = useState("");
  const [labCategory, setLabCategory] = useState<
    "lab" | "imaging" | "dental_xray" | "discharge_summary" | "other"
  >("lab");
  const [labPriority, setLabPriority] = useState<"routine" | "urgent">("routine");
  const [labInstructions, setLabInstructions] = useState("");

  const workspaceQuery = useQuery({
    queryKey: queryKeys.doctor.workspace(clinicSlug),
    queryFn: ({ signal }) => doctorApi.getWorkspace(clinicSlug, signal),
    enabled: Boolean(clinicSlug),
    retry: false,
  });

  const clinicQueueQuery = useQuery({
    queryKey: queryKeys.doctor.clinicAppointments(clinicSlug),
    queryFn: ({ signal }) => doctorApi.listClinicAppointments(clinicSlug, signal),
    enabled: Boolean(clinicSlug && workspaceQuery.data?.active_session),
    retry: false,
  });

  const updateQueueStatusMutation = useMutation({
    mutationFn: (payload: { appointmentId: string; status: "completed" | "cancelled" }) =>
      doctorApi.updateAppointmentStatus(clinicSlug, payload.appointmentId, {
        status: payload.status,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.doctor.clinicAppointments(clinicSlug),
      });
      refreshLongitudinal();
    },
  });

  const longitudinalQuery = useQuery({
    queryKey: queryKeys.doctor.longitudinalRecord(clinicSlug, activePatient?.patient_id ?? ""),
    queryFn: ({ signal }) =>
      doctorApi.getLongitudinalRecord(clinicSlug, activePatient!.patient_id, signal),
    enabled: Boolean(clinicSlug && activePatient?.patient_id),
    retry: false,
  });

  const nurseObsQuery = useQuery({
    queryKey: queryKeys.doctor.nurseObservations(clinicSlug, activePatient?.patient_id ?? ""),
    queryFn: ({ signal }) =>
      doctorApi.getPatientNurseObservations(clinicSlug, activePatient!.patient_id, signal),
    enabled: Boolean(clinicSlug && activePatient?.patient_id && activeTab === "nursing"),
    retry: false,
  });

  const labOrdersQuery = useQuery({
    queryKey: queryKeys.doctor.labOrders(clinicSlug, activePatient?.patient_id ?? ""),
    queryFn: ({ signal }) =>
      doctorApi.getPatientLabOrders(clinicSlug, activePatient!.patient_id, signal),
    enabled: Boolean(clinicSlug && activePatient?.patient_id && activeTab === "reports"),
    retry: false,
  });

  const createLabOrderMutation = useMutation({
    mutationFn: () =>
      doctorApi.createLabOrder(clinicSlug, activePatient!.patient_id, {
        encounter_id: labEncounterId,
        test_name: labTestName.trim(),
        order_category: labCategory,
        priority: labPriority,
        specimen_or_instructions: labInstructions.trim(),
      }),
    onSuccess: (created) => {
      setActionError(null);
      setActionMessage(`Diagnostic test "${created.test_name}" ordered for clinic lab.`);
      setLabTestName("");
      setLabInstructions("");
      if (activePatient) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.doctor.labOrders(clinicSlug, activePatient.patient_id),
        });
      }
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to place lab order.");
    },
  });

  const assignNurseTaskMutation = useMutation({
    mutationFn: () =>
      doctorApi.assignNurseTask(clinicSlug, activePatient!.patient_id, {
        title: taskTitle.trim(),
        task_type: taskType,
        priority: taskPriority,
        instructions: taskInstructions.trim(),
      }),
    onSuccess: () => {
      setActionError(null);
      setActionMessage("Care task assigned to your clinic's nursing station.");
      setTaskTitle("");
      setTaskInstructions("");
      if (activePatient) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.doctor.nurseObservations(clinicSlug, activePatient.patient_id),
        });
      }
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to assign nurse task.");
    },
  });

  const refreshLongitudinal = () => {
    if (!activePatient) return;
    void queryClient.invalidateQueries({
      queryKey: queryKeys.doctor.longitudinalRecord(clinicSlug, activePatient.patient_id),
    });
  };

  const lookupMutation = useMutation({
    mutationFn: (patientIdInput: string) => doctorApi.lookupPatient(clinicSlug, patientIdInput),
    onSuccess: (patientHeader) => {
      setLookupError(null);
      setActionError(null);
      setActionMessage(null);
      if (activePatient?.patient_id !== patientHeader.patient_id) {
        // Parent state survives a patient switch. Never seed another patient's
        // form (or their autosave) with the previous patient's values.
        setDiscipline("medical");
        setChiefComplaint("");
        setExamAnalysis("");
        setPrivateNotes("");
        setFinalizeImmediately(false);
        setRxEncounterId(null);
        setMedName("");
        setMedDosage("");
        setMedFreq("");
        setMedDuration("");
        setMedInstructions("");
        setRxNotes("");
        setAddendumTarget(null);
        setAddendumReason("");
        setAddendumText("");
        setHistCategory("medical_condition");
        setHistTitle("");
        setHistStatus("active");
        setHistDetails("");
        setApptStart("");
        setApptVisitType("follow_up");
        setApptNotes("");
        setRepEncounterId("");
        setRepFile(null);
        setRepCategory("lab");
        setRepTitle("");
        setRetractReportId(null);
        setRetractReason("");
        setTaskTitle("");
        setTaskType("vitals");
        setTaskPriority("routine");
        setTaskInstructions("");
        setLabEncounterId("");
        setLabTestName("");
        setLabCategory("lab");
        setLabPriority("routine");
        setLabInstructions("");
      }
      setActivePatient(patientHeader);
      setActiveTab("timeline");
    },
    onError: (err) => {
      setActivePatient(null);
      setLookupError(
        err instanceof ApiProblemError
          ? err.detail
          : "No active Namma Arogya patient matched the supplied Patient ID.",
      );
    },
  });

  const createEncounterMutation = useMutation({
    mutationFn: () =>
      doctorApi.createEncounter(clinicSlug, activePatient!.patient_id, {
        discipline,
        chief_complaint: chiefComplaint.trim(),
        examination_analysis: examAnalysis.trim(),
        private_clinical_notes: privateNotes.trim() ? privateNotes.trim() : null,
        finalize_immediately: finalizeImmediately,
      }),
    onSuccess: (enc) => {
      setActionError(null);
      setActionMessage(
        enc.status === "finalized"
          ? "Encounter finalized and published read-only to the Patient Portal."
          : "Draft encounter saved. Finalize it when ready to publish to the Patient Portal.",
      );
      setChiefComplaint("");
      setExamAnalysis("");
      setPrivateNotes("");
      setFinalizeImmediately(false);
      setActiveTab("timeline");
      refreshLongitudinal();
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to save encounter.");
    },
  });

  const finalizeEncounterMutation = useMutation({
    mutationFn: (encounterId: string) => doctorApi.finalizeEncounter(clinicSlug, encounterId),
    onSuccess: () => {
      setActionError(null);
      setActionMessage("Encounter and attached prescriptions finalized immutably.");
      refreshLongitudinal();
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to finalize encounter.");
    },
  });

  const createRxMutation = useMutation({
    mutationFn: () =>
      doctorApi.createPrescription(clinicSlug, rxEncounterId!, {
        notes: rxNotes.trim(),
        items: [
          {
            medicine_name: medName.trim(),
            dosage: medDosage.trim(),
            frequency: medFreq.trim(),
            duration: medDuration.trim(),
            instructions: medInstructions.trim(),
          },
        ],
      }),
    onSuccess: () => {
      setActionError(null);
      setActionMessage("Prescription recorded on encounter.");
      setRxEncounterId(null);
      setMedName("");
      setMedDosage("");
      setMedFreq("");
      setMedDuration("");
      setMedInstructions("");
      setRxNotes("");
      refreshLongitudinal();
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to add prescription.");
    },
  });

  const createHistoryMutation = useMutation({
    mutationFn: () =>
      doctorApi.createHistoryEntry(clinicSlug, activePatient!.patient_id, {
        category: histCategory,
        title: histTitle.trim(),
        clinical_status: histStatus,
        details: histDetails.trim(),
      }),
    onSuccess: () => {
      setActionError(null);
      setActionMessage("Clinical history / surgery entry recorded immutably.");
      setHistTitle("");
      setHistDetails("");
      refreshLongitudinal();
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to save history entry.");
    },
  });

  const createAddendumMutation = useMutation({
    mutationFn: () =>
      doctorApi.createAddendum(clinicSlug, {
        target_type: addendumTarget!.type,
        target_id: addendumTarget!.id,
        reason: addendumReason.trim(),
        correction_text: addendumText.trim(),
      }),
    onSuccess: () => {
      setActionError(null);
      setActionMessage("Append-only clinical correction addendum saved.");
      setAddendumTarget(null);
      setAddendumReason("");
      setAddendumText("");
      refreshLongitudinal();
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to append addendum.");
    },
  });

  const createAppointmentMutation = useMutation({
    mutationFn: () => {
      const start = new Date(apptStart);
      const end = new Date(start.getTime() + 30 * 60_000);
      return doctorApi.createAppointment(clinicSlug, activePatient!.patient_id, {
        scheduled_start_at: start.toISOString(),
        scheduled_end_at: end.toISOString(),
        visit_type: apptVisitType,
        notes: apptNotes.trim(),
      });
    },
    onSuccess: () => {
      setActionError(null);
      setActionMessage("Follow-up appointment scheduled and visible in Patient Portal.");
      setApptStart("");
      setApptNotes("");
      refreshLongitudinal();
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to schedule appointment.");
    },
  });

  const uploadReportMutation = useMutation({
    mutationFn: async () => {
      if (!repFile) throw new Error("Choose a PDF, JPEG, PNG, or WebP file to upload.");
      const allowed: readonly AllowedReportMime[] = [
        "application/pdf",
        "image/jpeg",
        "image/png",
        "image/webp",
      ];
      if (!allowed.includes(repFile.type as AllowedReportMime)) {
        throw new Error("Only PDF, JPEG, PNG, or WebP files are permitted (max 10 MB).");
      }
      const targetEncounterId = repEncounterId || record?.encounters.find((e) => e.authoring_clinic_id === record.viewing_clinic_id && e.authoring_doctor_user_id === record.viewing_doctor_user_id)?.id;
      if (!targetEncounterId) {
        throw new Error("Create an encounter in your active clinic before attaching a report.");
      }
      const init = await doctorApi.initiateReportUpload(clinicSlug, targetEncounterId, {
        title: repTitle.trim(),
        report_category: repCategory,
        filename: repFile.name,
        content_type: repFile.type as AllowedReportMime,
        size_bytes: repFile.size,
      });
      const putResp = await fetch(init.upload_url, {
        method: "PUT",
        headers: { "Content-Type": init.required_content_type },
        body: repFile,
      });
      if (!putResp.ok) {
        throw new Error(`Private S3 upload failed (${putResp.status}).`);
      }
      return doctorApi.confirmReportUpload(clinicSlug, init.report.id);
    },
    onSuccess: () => {
      setActionError(null);
      setActionMessage("Diagnostic report verified (magic bytes + SHA-256) and stored privately.");
      setRepTitle("");
      setRepFile(null);
      refreshLongitudinal();
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(
        err instanceof ApiProblemError
          ? err.detail
          : err instanceof Error
            ? err.message
            : "Unable to upload report.",
      );
    },
  });

  const retractReportMutation = useMutation({
    mutationFn: () => doctorApi.retractReport(clinicSlug, retractReportId!, retractReason.trim()),
    onSuccess: () => {
      setActionError(null);
      setActionMessage("Report soft-retracted and hidden from the Patient Portal (audited).");
      setRetractReportId(null);
      setRetractReason("");
      refreshLongitudinal();
    },
    onError: (err) => {
      setActionMessage(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to retract report.");
    },
  });

  async function handleDownloadDoctorReport(reportId: string) {
    try {
      const dl = await doctorApi.getReportDownloadUrl(clinicSlug, reportId);
      window.open(dl.download_url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to generate signed download link.");
    }
  }

  const endSessionMutation = useMutation({
    mutationFn: () => doctorApi.endClinicSession(),
    onSuccess: () => {
      setActivePatient(null);
      queryClient.removeQueries({ queryKey: queryKeys.doctor.all() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.me() });
      navigate("/doctor/select-clinic");
    },
  });

  function handleLookupSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = lookupInput.trim();
    if (!trimmed) return;
    setLookupError(null);
    lookupMutation.mutate(trimmed);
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
      // Clear RAM cache even if upstream fails
    } finally {
      setActivePatient(null);
      clearAuthMemory();
      queryClient.clear();
      navigate("/login", { replace: true });
    }
  }

  const wsError = workspaceQuery.error instanceof ApiProblemError ? workspaceQuery.error : null;
  const longError =
    longitudinalQuery.error instanceof ApiProblemError ? longitudinalQuery.error : null;
  const record = longitudinalQuery.data;

  const doctorChartItems = activePatient
    ? [
        {
          id: "timeline" as const,
          label: "Longitudinal Timeline",
          badge: record?.encounters.length ?? 0,
        },
        {
          id: "encounter" as const,
          label: "+ New Encounter & Analysis",
          accent: "orange" as const,
        },
        {
          id: "history" as const,
          label: "History & Surgeries",
          badge:
            (record?.history_entries.length ?? 0) + (record?.surgeries.length ?? 0),
        },
        {
          id: "reports" as const,
          label: "Reports",
          badge: record?.reports.length ?? 0,
        },
        {
          id: "appointments" as const,
          label: "Appointments",
          badge: record?.appointments.length ?? 0,
          accent: "orange" as const,
        },
        { id: "nursing" as const, label: "Vitals & Nurse Tasks" },
        {
          id: "insurance" as const,
          label: "Insurance Clearance",
          accent: "orange" as const,
        },
        { id: "v3ops" as const, label: "Clinical Ops & Templates" },
      ]
    : [
        {
          id: "timeline" as const,
          label: "Clinic Shift & Lookup",
        },
      ];

  return (
    <PortalShell
      themeClass="cs-doctor-theme"
      badgeLabel={t("doctor.badge")}
      subtitle={
        workspaceQuery.data
          ? `${workspaceQuery.data.doctor.full_name} · ${workspaceQuery.data.active_session.clinic_name}`
          : `Clinic: ${clinicSlug}`
      }
      navLabel="Doctor Chart Sections"
      sidebarTitle={activePatient ? "Clinical Chart" : "Doctor Shift"}
      items={doctorChartItems}
      activeId={activeTab}
      onSelect={setActiveTab}
      extraActions={
        <button
          type="button"
          className="cs-btn cs-btn-secondary cs-btn-compact"
          disabled={endSessionMutation.isPending}
          onClick={() => endSessionMutation.mutate()}
        >
          <ActionLabel pending={endSessionMutation.isPending} idle={t("doctor.endActiveShift")} busy={t("doctor.endingShift")} />
        </button>
      }
      onSignOut={() => void handleLogout(false)}
      onSignOutAll={() => void handleLogout(true)}
    >
        {workspaceQuery.isLoading ? (
          <section className="cs-skeleton-card" role="status" aria-live="polite">
            <div className="cs-skeleton-block" style={{ width: 170, height: 14 }} />
            <div className="cs-skeleton-block" style={{ width: "54%", height: 28 }} />
            <div className="cs-skeleton-block" style={{ width: "78%", height: 14 }} />
            <p className="cs-muted" style={{ margin: "0.25rem 0 0" }}>
              Verifying active clinic session...
            </p>
          </section>
        ) : wsError ? (
          <section className="cs-card" role="alert">
            <h2>{wsError.title}</h2>
            <p className="cs-alert cs-alert-error">{wsError.detail}</p>
            <div className="cs-topbar-actions">
              <Link to="/doctor/select-clinic" className="cs-btn cs-btn-primary cs-link-btn">
                {t("doctor.selectClinicTitle")}
              </Link>
              <Link to="/login" className="cs-btn cs-btn-secondary cs-link-btn">
                {t("auth.backToSignIn")}
              </Link>
            </div>
          </section>
        ) : workspaceQuery.data ? (
          <>
            <details key={activePatient?.patient_id ?? "clinic"} open={!activePatient} className="na-clinic-tools">
              <summary>{workspaceQuery.data.active_session.clinic_name} · {t("doctor.lookupTitle")}</summary>
            <section className="cs-card cs-patient-id-card" data-testid="doctor-active-clinic">
              <span className="cs-badge">{t("doctor.activeShiftBanner")}</span>
              <h1>{workspaceQuery.data.active_session.clinic_name}</h1>
              <p className="cs-muted">{t("doctor.activeShiftRule")}</p>
              <dl className="cs-meta-grid">
                <div>
                  <dt>Doctor</dt>
                  <dd>{workspaceQuery.data.doctor.full_name}</dd>
                </div>
                <div>
                  <dt>{t("doctor.registrationLabel")}</dt>
                  <dd>{workspaceQuery.data.doctor.registration_number}</dd>
                </div>
                <div>
                  <dt>{t("doctor.disciplineLabel")}</dt>
                  <dd>
                    {workspaceQuery.data.doctor.discipline.toUpperCase()} —{" "}
                    {workspaceQuery.data.doctor.specialty}
                  </dd>
                </div>
                <div>
                  <dt>{t("doctor.leaseExpiresLabel")}</dt>
                  <dd>
                    {new Date(workspaceQuery.data.active_session.expires_at).toLocaleTimeString()}
                  </dd>
                </div>
              </dl>
              <div className="cs-topbar-actions" style={{ marginTop: "1rem" }}>
                <Link to="/doctor/select-clinic" className="cs-btn cs-btn-secondary cs-link-btn">
                  {t("doctor.switchClinicLink")}
                </Link>
              </div>
            </section>

            {/* Slice 3: Audited Exact Patient ID Lookup (DOC-02) */}
            <section className="cs-card" data-testid="doctor-patient-lookup">
              <h2>{t("doctor.lookupTitle")}</h2>
              <p className="cs-muted">{t("doctor.lookupSubtitle")}</p>
              <form onSubmit={handleLookupSubmit} className="cs-inline-form cs-lookup-bar">
                <input
                  aria-label="Namma Arogya Patient ID"
                  name="namma_arogya_id"
                  type="text"
                  required
                  placeholder={t("doctor.lookupPlaceholder")}
                  value={lookupInput}
                  onChange={(e) => setLookupInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="cs-btn cs-btn-primary"
                  disabled={lookupMutation.isPending}
                >
                  <ActionLabel pending={lookupMutation.isPending} idle={t("doctor.lookupButton")} busy={t("doctor.lookingUp")} />
                </button>
                {activePatient && (
                  <button
                    type="button"
                    className="cs-btn cs-btn-secondary"
                    onClick={() => {
                      setActivePatient(null);
                      setLookupError(null);
                      setActionMessage(null);
                      setActionError(null);
                    }}
                  >
                    {t("doctor.clearPatient")}
                  </button>
                )}
              </form>
              {lookupError && (
                <p className="cs-alert cs-alert-error" role="alert" style={{ marginTop: "0.75rem" }}>
                  {lookupError}
                </p>
              )}
            </section>

            {/* Track C (V2): Doctor Active-Clinic Appointment Queue */}
            {clinicQueueQuery.isLoading && <InlineSkeleton label="Loading clinic appointments..." />}
            {clinicQueueQuery.isError && !clinicQueueQuery.data && <LoadError retry={() => void clinicQueueQuery.refetch()} />}
            {clinicQueueQuery.data && clinicQueueQuery.data.items.length > 0 && (
              <section className="cs-card" data-testid="doctor-clinic-queue">
                <div className="cs-section-header">
                  <div>
                    <span className="cs-eyebrow">Active Clinic Schedule</span>
                    <h2>Clinic Appointments ({clinicQueueQuery.data.items.length})</h2>
                  </div>
                </div>
                <div className="cs-record-list">
                  {clinicQueueQuery.data.items.map((appt) => (
                    <article key={appt.id} className="cs-record-item">
                      <div className="cs-record-header">
                        <div>
                          {appt.queue_token && (
                            <>
                              <span className="cs-badge cs-badge-success">
                                Token {appt.queue_token}
                              </span>{" "}
                            </>
                          )}
                          <span
                            className={`cs-badge ${
                              appt.status === "cancelled" || appt.status === "no_show"
                                ? "cs-badge-warn"
                                : appt.status === "checked_in"
                                  ? "cs-badge-success"
                                  : ""
                            }`}
                          >
                            {appt.visit_type.replace("_", " ")} · {appt.status}
                          </span>{" "}
                          <span className="cs-contour-pill">
                            {appt.booked_by_role === "patient"
                              ? "Patient-booked"
                              : appt.booked_by_role === "receptionist"
                                ? "Desk-booked"
                                : "Doctor-booked"}
                          </span>
                          <h4 style={{ margin: "0.35rem 0 0.15rem" }}>
                            {appt.patient_name}{" "}
                            <span className="cs-contour-pill">{appt.patient_namma_arogya_id}</span>
                          </h4>
                          <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                            {new Date(appt.scheduled_start_at).toLocaleString()}
                            {appt.notes ? ` · ${appt.notes}` : ""}
                          </div>
                        </div>
                        <div className="cs-action-row">
                          <button
                            type="button"
                            className="cs-btn cs-btn-secondary"
                            disabled={lookupMutation.isPending}
                            onClick={() => {
                              setLookupInput(appt.patient_namma_arogya_id);
                              lookupMutation.mutate(appt.patient_namma_arogya_id);
                            }}
                          >
                            Open Chart
                          </button>
                          {(appt.status === "scheduled" || appt.status === "checked_in") && (
                            <>
                              <button
                                type="button"
                                className="cs-btn cs-btn-quiet"
                                disabled={updateQueueStatusMutation.isPending}
                                onClick={() =>
                                  updateQueueStatusMutation.mutate({
                                    appointmentId: appt.id,
                                    status: "completed",
                                  })
                                }
                              >
                                Mark Completed
                              </button>
                              <button
                                type="button"
                                className="cs-btn cs-btn-quiet"
                                disabled={updateQueueStatusMutation.isPending}
                                onClick={() =>
                                  updateQueueStatusMutation.mutate({
                                    appointmentId: appt.id,
                                    status: "cancelled",
                                  })
                                }
                              >
                                Cancel
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            </details>
            {/* Slices 3 & 4: Verified Patient Chart, Cross-Provider Longitudinal History & Authoring */}
            {activePatient && (
              <section className="cs-card cs-patient-id-card" data-testid="doctor-patient-chart">
                <div className="cs-patient-id-header">
                  <div>
                    <span className="cs-badge">{t("doctor.grantActiveBadge")}</span>
                  </div>
                  <div className="cs-muted" style={{ fontSize: "0.82rem" }}>
                    Grant expires: {new Date(activePatient.grant_expires_at).toLocaleString()}
                  </div>
                </div>

                <PatientIdQrCard key={activePatient.patient_id} clinician
                  patientId={activePatient.namma_arogya_id} fullName={activePatient.full_name} />
                {activeTab === "timeline" && (
                <dl className="cs-meta-grid">
                  <div>
                    <dt>{t("register.contactNumber")}</dt>
                    <dd>{activePatient.contact_number}</dd>
                  </div>
                  <div>
                    <dt>{t("register.permanentAddress")}</dt>
                    <dd>{activePatient.permanent_address}</dd>
                  </div>
                  <div>
                    <dt>{t("portal.statusLabel")}</dt>
                    <dd>{activePatient.status}</dd>
                  </div>
                </dl>

                )}
                {actionMessage && (
                  <div style={{ marginTop: "0.85rem" }}>
                    <ToastBanner
                      tone="info"
                      message={actionMessage}
                      onDismiss={() => setActionMessage(null)}
                    />
                  </div>
                )}
                {actionError && (
                  <div style={{ marginTop: "0.85rem" }}>
                    <ToastBanner
                      tone="error"
                      message={actionError}
                      onDismiss={() => setActionError(null)}
                    />
                  </div>
                )}

                <div style={{ marginTop: "1rem" }}>

                {longitudinalQuery.isLoading ? (
                  <InlineSkeleton rows={4} label="Loading audited longitudinal record..." />
                ) : longError ? (
                  <p className="cs-alert cs-alert-error" role="alert">
                    {longError.detail}
                  </p>
                ) : record ? (
                  <>
                    {activeTab === "timeline" && <>
                    <div className="cs-section-header" style={{ marginTop: "0.85rem" }}>
                      <span className="cs-eyebrow">Clinical Summary</span>
                      <button
                        type="button"
                        className="cs-btn cs-btn-quiet"
                        onClick={() =>
                          printHealthSummarySheet({
                            patient: activePatient,
                            summary: record.summary,
                            prescriptions: record.prescriptions,
                          })
                        }
                      >
                        {t("portal.printSummary")}
                      </button>
                    </div>
                    <dl className="cs-meta-grid" data-testid="doctor-longitudinal-summary">
                      <div className={record.summary.active_allergies.length ? "cs-meta-allergy" : ""}>
                        <dt>Active Allergies</dt>
                        <dd>
                          {record.summary.active_allergies.length
                            ? record.summary.active_allergies.join(", ")
                            : "None recorded"}
                        </dd>
                      </div>
                      <div>
                        <dt>Ongoing Medical / Dental Conditions</dt>
                        <dd>
                          {record.summary.ongoing_conditions.length
                            ? record.summary.ongoing_conditions.join(", ")
                            : "None recorded"}
                        </dd>
                      </div>
                      <div>
                        <dt>Finalized Encounters / Prescriptions</dt>
                        <dd>
                          {record.summary.total_finalized_encounters} encounters ·{" "}
                          {record.summary.active_prescriptions_count} Rx ·{" "}
                          {record.summary.recent_surgeries_count} surgeries
                        </dd>
                      </div>
                      <div>
                        <dt>Cross-Clinic Protection</dt>
                        <dd>
                          {record.cross_provider_read_only_for_other_clinics
                            ? "Read-Only Enforced"
                            : "Standard"}
                        </dd>
                      </div>
                    </dl>

                    </>}
                    <div key={activeTab} className="cs-tab-panel">
                    {activeTab === "timeline" && (
                      <div style={{ marginTop: "1.25rem" }}>
                        <h3>{t("doctor.longitudinalTitle")}</h3>
                        <p className="cs-muted">{t("doctor.longitudinalReadOnlyNote")}</p>
                        {record.encounters.length === 0 ? (
                          <p className="cs-muted">
                            No encounters recorded yet. Open &ldquo;+ New Encounter &amp; Analysis&rdquo; to document this visit.
                          </p>
                        ) : (
                          <div className="cs-record-list">
                            {record.encounters.map((enc) => (
                              <article key={enc.id} className="cs-record-item">
                                <div className="cs-record-header">
                                  <div>
                                    <span className="cs-badge">
                                      {enc.discipline.toUpperCase()} · {enc.status.toUpperCase()}
                                    </span>{" "}
                                    {enc.authoring_clinic_id !== record.viewing_clinic_id && (
                                      <span className="cs-badge cs-badge-warn">
                                        Other Clinic — Read-Only
                                      </span>
                                    )}
                                    <h4 style={{ margin: "0.35rem 0 0.15rem" }}>
                                      {enc.chief_complaint}
                                    </h4>
                                    <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                                      {enc.encounter_date} · {enc.authoring_doctor_name} (
                                      {enc.authoring_doctor_specialty}) · {enc.authoring_clinic_name},{" "}
                                      {enc.authoring_clinic_city}
                                    </div>
                                  </div>
                                  <div className="cs-topbar-actions">
                                    {enc.editable_by_current_doctor && (
                                      <button
                                        type="button"
                                        className="cs-btn cs-btn-primary"
                                        disabled={finalizeEncounterMutation.isPending}
                                        onClick={() => finalizeEncounterMutation.mutate(enc.id)}
                                      >
                                        Finalize Encounter
                                      </button>
                                    )}
                                    {(enc.editable_by_current_doctor ||
                                      enc.amendable_by_current_doctor) && (
                                      <button
                                        type="button"
                                        className="cs-btn cs-btn-secondary"
                                        onClick={() => setRxEncounterId(enc.id)}
                                      >
                                        + Add Prescription
                                      </button>
                                    )}
                                    {enc.amendable_by_current_doctor && (
                                      <button
                                        type="button"
                                        className="cs-btn cs-btn-secondary"
                                        onClick={() =>
                                          setAddendumTarget({ type: "encounter", id: enc.id })
                                        }
                                      >
                                        + Append Addendum
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {enc.examination_analysis && (
                                  <p style={{ margin: "0.5rem 0" }}>
                                    <strong>Examination &amp; Analysis:</strong>{" "}
                                    {enc.examination_analysis}
                                  </p>
                                )}

                                {enc.private_clinical_notes && (
                                  <div className="cs-private-note-box">
                                    <strong>Doctor-Only Private Notes (Hidden From Patient):</strong>{" "}
                                    {enc.private_clinical_notes}
                                  </div>
                                )}

                                {enc.prescriptions.length > 0 && (
                                  <div style={{ marginTop: "0.6rem" }}>
                                    <strong>Prescriptions ({enc.prescriptions.length}):</strong>
                                    {enc.prescriptions.map((rx) => (
                                      <div key={rx.id} style={{ marginTop: "0.55rem" }}>
                                        <div className="cs-section-header">
                                          <span className="cs-contour-pill">
                                            Rx ({rx.status}) {rx.notes ? `— ${rx.notes}` : ""}
                                          </span>
                                          <button
                                            type="button"
                                            className="cs-btn cs-btn-quiet"
                                            onClick={() =>
                                              printPrescriptionSheet({
                                                prescription: rx,
                                                patientName: activePatient.full_name,
                                                patientId: activePatient.namma_arogya_id,
                                                doctorRegistrationNumber:
                                                  enc.authoring_doctor_registration_number,
                                                encounterDate: enc.encounter_date,
                                                chiefComplaint: enc.chief_complaint,
                                              })
                                            }
                                          >
                                            {t("portal.printPrescription")}
                                          </button>
                                        </div>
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
                                              {rx.items.map((item) => (
                                                <tr key={item.id}>
                                                  <td>{item.medicine_name}</td>
                                                  <td>{item.dosage}</td>
                                                  <td>{item.frequency}</td>
                                                  <td>{item.duration}</td>
                                                  <td>{item.instructions || "—"}</td>
                                                </tr>
                                              ))}
                                            </tbody>
                                          </table>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}

                                {enc.addenda.map((ad) => (
                                  <div key={ad.id} className="cs-addendum-box">
                                    <strong>
                                      Correction Addendum ({ad.authoring_doctor_name},{" "}
                                      {ad.authoring_clinic_name}):
                                    </strong>{" "}
                                    <em>{ad.reason}</em> — {ad.correction_text}
                                  </div>
                                ))}

                                {rxEncounterId === enc.id && (
                                  <DraftForm
                                    draft="rx" clinic={clinicSlug} context={JSON.stringify([activePatient.patient_id, enc.id])}
                                    fields={{
                                      medName: [medName, setMedName],
                                      medDosage: [medDosage, setMedDosage],
                                      medFreq: [medFreq, setMedFreq],
                                      medDuration: [medDuration, setMedDuration],
                                      medInstructions: [medInstructions, setMedInstructions],
                                      rxNotes: [rxNotes, setRxNotes],
                                    }}
                                    className="cs-form"
                                    style={{ marginTop: "0.85rem" }}
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      createRxMutation.mutate();
                                    }}
                                  >
                                    <strong>Add Structured Prescription</strong>
                                    <div className="cs-grid-2">
                                      <label className="cs-field">
                                        <span>Medicine name</span>
                                        <input
                                          required
                                          value={medName}
                                          onChange={(e) => setMedName(e.target.value)}
                                          placeholder="e.g., Amoxicillin 500mg"
                                        />
                                      </label>
                                      <label className="cs-field">
                                        <span>Dosage</span>
                                        <input
                                          required
                                          value={medDosage}
                                          onChange={(e) => setMedDosage(e.target.value)}
                                          placeholder="e.g., 1 tablet"
                                        />
                                      </label>
                                      <label className="cs-field">
                                        <span>Frequency</span>
                                        <input
                                          required
                                          value={medFreq}
                                          onChange={(e) => setMedFreq(e.target.value)}
                                          placeholder="e.g., Twice daily (1-0-1)"
                                        />
                                      </label>
                                      <label className="cs-field">
                                        <span>Duration</span>
                                        <input
                                          required
                                          value={medDuration}
                                          onChange={(e) => setMedDuration(e.target.value)}
                                          placeholder="e.g., 5 days"
                                        />
                                      </label>
                                    </div>
                                    <label className="cs-field">
                                      <span>Instructions</span>
                                      <input
                                        value={medInstructions}
                                        onChange={(e) => setMedInstructions(e.target.value)}
                                        placeholder="After meals"
                                      />
                                    </label>
                                    <label className="cs-field">
                                      <span>Prescription notes</span>
                                      <input
                                        value={rxNotes}
                                        onChange={(e) => setRxNotes(e.target.value)}
                                        placeholder="Optional clinical instructions"
                                      />
                                    </label>
                                    <div className="cs-topbar-actions">
                                      <button
                                        type="submit"
                                        className="cs-btn cs-btn-primary"
                                        disabled={createRxMutation.isPending}
                                      >
                                        Save Prescription
                                      </button>
                                      <button
                                        type="button"
                                        className="cs-btn cs-btn-secondary"
                                        onClick={() => setRxEncounterId(null)}
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </DraftForm>
                                )}

                                {addendumTarget?.type === "encounter" &&
                                  addendumTarget.id === enc.id && (
                                    <DraftForm
                                      draft="addendum" clinic={clinicSlug} context={JSON.stringify([activePatient.patient_id, enc.id])}
                                      fields={{
                                        addendumReason: [addendumReason, setAddendumReason],
                                        addendumText: [addendumText, setAddendumText],
                                      }}
                                      className="cs-form"
                                      style={{ marginTop: "0.85rem" }}
                                      onSubmit={(e) => {
                                        e.preventDefault();
                                        createAddendumMutation.mutate();
                                      }}
                                    >
                                      <strong>Append Immutable Correction Addendum</strong>
                                      <label className="cs-field">
                                        <span>Reason for correction</span>
                                        <input
                                          required
                                          minLength={3}
                                          value={addendumReason}
                                          onChange={(e) => setAddendumReason(e.target.value)}
                                        />
                                      </label>
                                      <label className="cs-field">
                                        <span>Correction / clarification text</span>
                                        <textarea
                                          required
                                          minLength={3}
                                          rows={2}
                                          value={addendumText}
                                          onChange={(e) => setAddendumText(e.target.value)}
                                        />
                                      </label>
                                      <div className="cs-topbar-actions">
                                        <button
                                          type="submit"
                                          className="cs-btn cs-btn-primary"
                                          disabled={createAddendumMutation.isPending}
                                        >
                                          Append Addendum
                                        </button>
                                        <button
                                          type="button"
                                          className="cs-btn cs-btn-secondary"
                                          onClick={() => setAddendumTarget(null)}
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    </DraftForm>
                                  )}
                              </article>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {activeTab === "encounter" && (
                      <DraftForm
                        draft="encounter" clinic={clinicSlug} context={activePatient.patient_id}
                        fields={{
                          discipline: [discipline, setDiscipline],
                          chiefComplaint: [chiefComplaint, setChiefComplaint],
                          examAnalysis: [examAnalysis, setExamAnalysis],
                          privateNotes: [privateNotes, setPrivateNotes],
                        }}
                        className="cs-form"
                        style={{ marginTop: "1rem" }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          createEncounterMutation.mutate();
                        }}
                      >
                        <h3>Document Current Encounter ({workspaceQuery.data.active_session.clinic_name})</h3>
                        <label className="cs-field">
                          <span>Discipline</span>
                          <select
                            value={discipline}
                            onChange={(e) =>
                              setDiscipline(e.target.value as "medical" | "dental")
                            }
                          >
                            <option value="medical">Medical</option>
                            <option value="dental">Dental</option>
                          </select>
                        </label>
                        <label className="cs-field">
                          <span>Chief complaint</span>
                          <input
                            required
                            minLength={3}
                            value={chiefComplaint}
                            onChange={(e) => setChiefComplaint(e.target.value)}
                            placeholder="e.g., Persistent molar pain / Seasonal fever"
                          />
                        </label>
                        <label className="cs-field">
                          <span>Examination &amp; Analysis (visible read-only to patient once finalized)</span>
                          <textarea
                            rows={3}
                            value={examAnalysis}
                            onChange={(e) => setExamAnalysis(e.target.value)}
                            placeholder="Clinical examination findings, vitals, and diagnosis analysis..."
                          />
                        </label>
                        <label className="cs-field">
                          <span>Private Clinical Notes (optional — strictly hidden from Patient Portal)</span>
                          <textarea
                            rows={2}
                            value={privateNotes}
                            onChange={(e) => setPrivateNotes(e.target.value)}
                            placeholder="Optional working differential notes (authoring doctor only)"
                          />
                        </label>
                        <label className="cs-checkbox-field">
                          <input
                            type="checkbox"
                            checked={finalizeImmediately}
                            onChange={(e) => setFinalizeImmediately(e.target.checked)}
                          />
                          <span>
                            Finalize immediately (locks encounter immutably and publishes read-only
                            to the Patient Portal)
                          </span>
                        </label>
                        <button
                          type="submit"
                          className="cs-btn cs-btn-primary"
                          disabled={createEncounterMutation.isPending}
                        >
                          {finalizeImmediately ? "Save & Finalize Encounter" : "Save Draft Encounter"}
                        </button>
                      </DraftForm>
                    )}

                    {activeTab === "history" && (
                      <div style={{ marginTop: "1rem" }}>
                        <DraftForm
                          draft="history" clinic={clinicSlug} context={activePatient.patient_id}
                          fields={{
                            histCategory: [histCategory, setHistCategory],
                            histStatus: [histStatus, setHistStatus],
                            histTitle: [histTitle, setHistTitle],
                            histDetails: [histDetails, setHistDetails],
                          }}
                          className="cs-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            createHistoryMutation.mutate();
                          }}
                        >
                          <h3>Record Medical History, Dental History, Allergy or Surgery</h3>
                          <div className="cs-grid-2">
                            <label className="cs-field">
                              <span>Category</span>
                              <select
                                value={histCategory}
                                onChange={(e) =>
                                  setHistCategory(
                                    e.target.value as
                                      | "allergy"
                                      | "medical_condition"
                                      | "dental_history"
                                      | "surgery",
                                  )
                                }
                              >
                                <option value="allergy">Allergy</option>
                                <option value="medical_condition">Medical Condition</option>
                                <option value="dental_history">Dental History</option>
                                <option value="surgery">Surgery</option>
                              </select>
                            </label>
                            <label className="cs-field">
                              <span>Clinical status</span>
                              <select
                                value={histStatus}
                                onChange={(e) =>
                                  setHistStatus(
                                    e.target.value as "active" | "resolved" | "completed",
                                  )
                                }
                              >
                                <option value="active">Active</option>
                                <option value="resolved">Resolved</option>
                                <option value="completed">Completed</option>
                              </select>
                            </label>
                          </div>
                          <label className="cs-field">
                            <span>Condition / Allergy / Surgery Title</span>
                            <input
                              required
                              minLength={2}
                              value={histTitle}
                              onChange={(e) => setHistTitle(e.target.value)}
                              placeholder="e.g., Penicillin allergy / Root canal #46 / Appendectomy"
                            />
                          </label>
                          <label className="cs-field">
                            <span>Clinical details</span>
                            <textarea
                              rows={2}
                              value={histDetails}
                              onChange={(e) => setHistDetails(e.target.value)}
                            />
                          </label>
                          <button
                            type="submit"
                            className="cs-btn cs-btn-primary"
                            disabled={createHistoryMutation.isPending}
                          >
                            Save History / Surgery Entry
                          </button>
                        </DraftForm>

                        <h4 style={{ marginTop: "1.25rem" }}>
                          Recorded Medical, Dental &amp; Surgical History
                        </h4>
                        <div className="cs-record-list">
                          {[...record.history_entries, ...record.surgeries].map((h) => (
                            <article key={h.id} className="cs-record-item">
                              <span className="cs-badge">
                                {h.category.replace("_", " ")} · {h.clinical_status}
                              </span>
                              <h4 style={{ margin: "0.35rem 0 0.15rem" }}>{h.title}</h4>
                              <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                                {h.recorded_date} · {h.authoring_doctor_name} ·{" "}
                                {h.authoring_clinic_name}
                              </div>
                              {h.details && <p style={{ margin: "0.4rem 0 0" }}>{h.details}</p>}
                            </article>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeTab === "reports" && (
                      <div style={{ marginTop: "1rem" }}>
                        <DraftForm
                          draft="order" clinic={clinicSlug} context={activePatient.patient_id}
                          fields={{
                            labEncounterId: [labEncounterId, setLabEncounterId],
                            labTestName: [labTestName, setLabTestName],
                            labCategory: [labCategory, setLabCategory],
                            labPriority: [labPriority, setLabPriority],
                            labInstructions: [labInstructions, setLabInstructions],
                          }}
                          className="cs-form"
                          style={{ marginBottom: "1.25rem", paddingBottom: "1rem", borderBottom: "1px solid var(--na-border)" }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            createLabOrderMutation.mutate();
                          }}
                        >
                          <h3>Order Clinic Lab / Diagnostic Test</h3>
                          <p className="cs-muted">
                            Assign a lab or imaging test to your clinic&apos;s diagnostic technician.
                            Verified uploads attach automatically to the selected encounter.
                          </p>
                          <div className="cs-grid-2">
                            <label className="cs-field">
                              <span>Encounter</span>
                              <select
                                required
                                value={labEncounterId}
                                onChange={(e) => setLabEncounterId(e.target.value)}
                              >
                                <option value="">Select your encounter in this clinic...</option>
                                {record.encounters
                                  .filter(
                                    (e) =>
                                      e.authoring_clinic_id === record.viewing_clinic_id &&
                                      e.authoring_doctor_user_id === record.viewing_doctor_user_id,
                                  )
                                  .map((e) => (
                                    <option key={e.id} value={e.id}>
                                      {e.encounter_date} — {e.chief_complaint.slice(0, 50)} ({e.status})
                                    </option>
                                  ))}
                              </select>
                            </label>
                            <label className="cs-field">
                              <span>Test Name</span>
                              <input
                                required
                                minLength={2}
                                maxLength={160}
                                value={labTestName}
                                onChange={(e) => setLabTestName(e.target.value)}
                                placeholder="e.g., Complete Blood Count (CBC) & HbA1c"
                              />
                            </label>
                            <label className="cs-field">
                              <span>Category</span>
                              <select
                                value={labCategory}
                                onChange={(e) =>
                                  setLabCategory(
                                    e.target.value as
                                      | "lab"
                                      | "imaging"
                                      | "dental_xray"
                                      | "discharge_summary"
                                      | "other",
                                  )
                                }
                              >
                                <option value="lab">Lab Test</option>
                                <option value="imaging">Imaging / Scan</option>
                                <option value="dental_xray">Dental X-Ray</option>
                                <option value="other">Other Diagnostic</option>
                              </select>
                            </label>
                            <label className="cs-field">
                              <span>Priority</span>
                              <select
                                value={labPriority}
                                onChange={(e) =>
                                  setLabPriority(e.target.value as "routine" | "urgent")
                                }
                              >
                                <option value="routine">Routine</option>
                                <option value="urgent">Urgent</option>
                              </select>
                            </label>
                          </div>
                          <label className="cs-field">
                            <span>Specimen / Preparation Instructions (optional)</span>
                            <input
                              type="text"
                              maxLength={1000}
                              value={labInstructions}
                              onChange={(e) => setLabInstructions(e.target.value)}
                              placeholder="e.g., Fasting 8-10 hours EDTA + Fluoride tubes"
                            />
                          </label>
                          <button
                            type="submit"
                            className="cs-btn cs-btn-secondary"
                            disabled={createLabOrderMutation.isPending}
                          >
                            {createLabOrderMutation.isPending
                              ? "Submitting Order..."
                              : "Send Test Order to Clinic Lab"}
                          </button>
                        </DraftForm>

                        {labOrdersQuery.isLoading && <InlineSkeleton label="Loading lab orders..." />}
                        {labOrdersQuery.isError && !labOrdersQuery.data && <LoadError retry={() => void labOrdersQuery.refetch()} />}
                        {labOrdersQuery.data && labOrdersQuery.data.items.length > 0 && (
                          <div style={{ marginBottom: "1.25rem" }}>
                            <h4>Clinic Lab Orders ({labOrdersQuery.data.items.length})</h4>
                            <div className="cs-record-list">
                              {labOrdersQuery.data.items.map((lo) => (
                                <article key={lo.id} className="cs-record-item">
                                  <div className="cs-record-header">
                                    <div>
                                      <span className="cs-badge">{lo.status.replace("_", " ").toUpperCase()}</span>{" "}
                                      <span className="cs-contour-pill">{lo.priority.toUpperCase()}</span>
                                      <h4 style={{ margin: "0.3rem 0 0.1rem" }}>{lo.test_name}</h4>
                                      <div className="cs-muted" style={{ fontSize: "0.84rem", marginBottom: 0 }}>
                                        Ordered {new Date(lo.created_at).toLocaleString()}
                                        {lo.technician_notes ? ` · Tech: ${lo.technician_notes}` : ""}
                                      </div>
                                    </div>
                                  </div>
                                </article>
                              ))}
                            </div>
                          </div>
                        )}

                        <DraftForm
                          draft="report" clinic={clinicSlug} context={activePatient.patient_id}
                          fields={{
                            repEncounterId: [repEncounterId, setRepEncounterId],
                            repCategory: [repCategory, setRepCategory],
                            repTitle: [repTitle, setRepTitle],
                          }}
                          className="cs-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            uploadReportMutation.mutate();
                          }}
                        >
                          <h3>Upload Diagnostic Report (Private S3 + Magic-Byte Verification)</h3>
                          <p className="cs-muted">
                            Allowed: PDF, JPEG, PNG, WebP up to 10 MB. Disguised SVG/HTML/executables
                            are automatically rejected and deleted.
                          </p>
                          <div className="cs-grid-2">
                            <label className="cs-field">
                              <span>Attach to your encounter</span>
                              <select
                                required
                                value={repEncounterId}
                                onChange={(e) => setRepEncounterId(e.target.value)}
                              >
                                <option value="">Select your encounter in this clinic...</option>
                                {record.encounters
                                  .filter(
                                    (e) =>
                                      e.authoring_clinic_id === record.viewing_clinic_id &&
                                      e.authoring_doctor_user_id === record.viewing_doctor_user_id,
                                  )
                                  .map((e) => (
                                    <option key={e.id} value={e.id}>
                                      {e.encounter_date} — {e.chief_complaint.slice(0, 50)} ({e.status})
                                    </option>
                                  ))}
                              </select>
                            </label>
                            <label className="cs-field">
                              <span>Report category</span>
                              <select
                                value={repCategory}
                                onChange={(e) =>
                                  setRepCategory(
                                    e.target.value as
                                      | "lab"
                                      | "imaging"
                                      | "dental_xray"
                                      | "discharge_summary"
                                      | "other",
                                  )
                                }
                              >
                                <option value="lab">Lab Report</option>
                                <option value="imaging">Imaging / Scan</option>
                                <option value="dental_xray">Dental X-Ray</option>
                                <option value="discharge_summary">Discharge Summary</option>
                                <option value="other">Other Clinical Document</option>
                              </select>
                            </label>
                          </div>
                          <label className="cs-field">
                            <span>Report title</span>
                            <input
                              required
                              minLength={2}
                              value={repTitle}
                              onChange={(e) => setRepTitle(e.target.value)}
                              placeholder="e.g., Complete Blood Count (CBC) / Periapical X-Ray"
                            />
                          </label>
                          <label className="cs-field">
                            <span>Select PDF / JPEG / PNG / WebP file (max 10 MB)</span>
                            <input
                              type="file"
                              required
                              accept="application/pdf,image/jpeg,image/png,image/webp"
                              onChange={(e) => setRepFile(e.target.files?.[0] ?? null)}
                            />
                          </label>
                          <button
                            type="submit"
                            className="cs-btn cs-btn-primary"
                            disabled={uploadReportMutation.isPending}
                          >
                            {uploadReportMutation.isPending
                              ? "Uploading & Verifying Magic Bytes..."
                              : "Upload & Verify Report"}
                          </button>
                        </DraftForm>

                        <h4 style={{ marginTop: "1.25rem" }}>
                          Patient Diagnostic Reports ({record.reports.length})
                        </h4>
                        <div className="cs-record-list">
                          {record.reports.map((rep) => (
                            <article key={rep.id} className="cs-record-item">
                              <div className="cs-record-header">
                                <div>
                                  <span className="cs-badge">
                                    {rep.report_category.replace("_", " ")} ·{" "}
                                    {rep.upload_status.toUpperCase()}
                                  </span>
                                  <h4 style={{ margin: "0.35rem 0 0.15rem" }}>{rep.title}</h4>
                                  <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                                    {rep.original_filename} ({Math.max(1, Math.round(rep.size_bytes / 1024))} KB) ·{" "}
                                    {rep.authoring_doctor_name} · {rep.authoring_clinic_name}
                                  </div>
                                  {rep.retraction_reason && (
                                    <p className="cs-alert cs-alert-error" style={{ marginTop: "0.4rem" }}>
                                      Retracted: {rep.retraction_reason}
                                    </p>
                                  )}
                                </div>
                                <div className="cs-topbar-actions">
                                  {rep.upload_status === "verified" && (
                                    <button
                                      type="button"
                                      className="cs-btn cs-btn-secondary"
                                      onClick={() => void handleDownloadDoctorReport(rep.id)}
                                    >
                                      Download (60s Signed URL)
                                    </button>
                                  )}
                                  {rep.retractable_by_current_doctor && (
                                    <button
                                      type="button"
                                      className="cs-btn cs-btn-danger"
                                      onClick={() => setRetractReportId(rep.id)}
                                    >
                                      Soft-Retract
                                    </button>
                                  )}
                                </div>
                              </div>
                              {retractReportId === rep.id && (
                                <DraftForm
                                  draft="retract" clinic={clinicSlug} context={JSON.stringify([activePatient.patient_id, rep.id])}
                                  fields={{
                                    retractReason: [retractReason, setRetractReason],
                                  }}
                                  className="cs-form"
                                  style={{ marginTop: "0.75rem" }}
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    retractReportMutation.mutate();
                                  }}
                                >
                                  <label className="cs-field">
                                    <span>Mandatory retraction reason (audited)</span>
                                    <input
                                      required
                                      minLength={5}
                                      value={retractReason}
                                      onChange={(e) => setRetractReason(e.target.value)}
                                      placeholder="e.g., Uploaded wrong scan; replacement attached"
                                    />
                                  </label>
                                  <div className="cs-topbar-actions">
                                    <button type="submit" className="cs-btn cs-btn-danger">
                                      Confirm Soft-Retraction
                                    </button>
                                    <button
                                      type="button"
                                      className="cs-btn cs-btn-secondary"
                                      onClick={() => setRetractReportId(null)}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </DraftForm>
                              )}
                            </article>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeTab === "appointments" && (
                      <div style={{ marginTop: "1rem" }}>
                        <DraftForm
                          draft="appointment" clinic={clinicSlug} context={activePatient.patient_id}
                          fields={{
                            apptStart: [apptStart, setApptStart],
                            apptVisitType: [apptVisitType, setApptVisitType],
                            apptNotes: [apptNotes, setApptNotes],
                          }}
                          className="cs-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            createAppointmentMutation.mutate();
                          }}
                        >
                          <h3>Schedule Follow-Up Appointment</h3>
                          <div className="cs-grid-2">
                            <label className="cs-field">
                              <span>Date &amp; Time</span>
                              <input
                                type="datetime-local"
                                required
                                value={apptStart}
                                onChange={(e) => setApptStart(e.target.value)}
                              />
                            </label>
                            <label className="cs-field">
                              <span>Visit Type</span>
                              <select
                                value={apptVisitType}
                                onChange={(e) =>
                                  setApptVisitType(
                                    e.target.value as
                                      | "consultation"
                                      | "follow_up"
                                      | "dental_procedure"
                                      | "review",
                                  )
                                }
                              >
                                <option value="follow_up">Follow-Up</option>
                                <option value="consultation">Consultation</option>
                                <option value="dental_procedure">Dental Procedure</option>
                                <option value="review">Lab / Report Review</option>
                              </select>
                            </label>
                          </div>
                          <label className="cs-field">
                            <span>Appointment notes</span>
                            <input
                              value={apptNotes}
                              onChange={(e) => setApptNotes(e.target.value)}
                              placeholder="Bring fasting blood sugar lab report"
                            />
                          </label>
                          <button
                            type="submit"
                            className="cs-btn cs-btn-primary"
                            disabled={createAppointmentMutation.isPending}
                          >
                            Schedule Appointment
                          </button>
                        </DraftForm>

                        <h4 style={{ marginTop: "1.25rem" }}>Patient Appointments</h4>
                        <div className="cs-record-list">
                          {record.appointments.map((a) => (
                            <article key={a.id} className="cs-record-item">
                              <span className="cs-badge">
                                {a.visit_type.replace("_", " ")} · {a.status}
                              </span>
                              <div style={{ marginTop: "0.35rem" }}>
                                <strong>{new Date(a.scheduled_start_at).toLocaleString()}</strong> —{" "}
                                {a.clinic_name} ({a.doctor_name})
                              </div>
                              {a.notes && <p className="cs-muted">{a.notes}</p>}
                            </article>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeTab === "nursing" && (
                      <div style={{ marginTop: "1rem" }}>
                        <DraftForm
                          draft="task" clinic={clinicSlug} context={activePatient.patient_id}
                          fields={{
                            taskTitle: [taskTitle, setTaskTitle],
                            taskType: [taskType, setTaskType],
                            taskPriority: [taskPriority, setTaskPriority],
                            taskInstructions: [taskInstructions, setTaskInstructions],
                          }}
                          className="cs-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            assignNurseTaskMutation.mutate();
                          }}
                        >
                          <h3>Assign Care Task to Clinic Nursing Station</h3>
                          <div className="cs-grid-2">
                            <label className="cs-field">
                              <span>Task title</span>
                              <input
                                required
                                minLength={3}
                                placeholder="e.g., Check BP, SpO2 & temperature"
                                value={taskTitle}
                                onChange={(e) => setTaskTitle(e.target.value)}
                              />
                            </label>
                            <label className="cs-field">
                              <span>Task type</span>
                              <select
                                value={taskType}
                                onChange={(e) =>
                                  setTaskType(
                                    e.target.value as
                                      | "vitals"
                                      | "medication_admin"
                                      | "dressing"
                                      | "sample_collection"
                                      | "observation"
                                      | "follow_up",
                                  )
                                }
                              >
                                <option value="vitals">Vitals Check</option>
                                <option value="medication_admin">Medication / Injection</option>
                                <option value="dressing">Wound Dressing</option>
                                <option value="sample_collection">Sample Collection</option>
                                <option value="observation">Care Observation</option>
                                <option value="follow_up">Follow-Up Check</option>
                              </select>
                            </label>
                            <label className="cs-field">
                              <span>Priority</span>
                              <select
                                value={taskPriority}
                                onChange={(e) =>
                                  setTaskPriority(e.target.value as "routine" | "urgent")
                                }
                              >
                                <option value="routine">Routine</option>
                                <option value="urgent">Urgent</option>
                              </select>
                            </label>
                          </div>
                          <label className="cs-field">
                            <span>Nursing instructions</span>
                            <input
                              value={taskInstructions}
                              onChange={(e) => setTaskInstructions(e.target.value)}
                              placeholder="Optional clinical directions for the nurse"
                            />
                          </label>
                          <div>
                            <button
                              type="submit"
                              className="cs-btn cs-btn-primary"
                              disabled={assignNurseTaskMutation.isPending}
                            >
                              <ActionLabel pending={assignNurseTaskMutation.isPending} idle="Assign Nurse Task" busy="Assigning..." />
                            </button>
                          </div>
                        </DraftForm>

                        <h4 style={{ marginTop: "1.25rem" }}>
                          Nurse-Recorded Vitals{nurseObsQuery.data && ` (${nurseObsQuery.data.vitals.length})`}
                        </h4>
                        {nurseObsQuery.isLoading ? (
                          <InlineSkeleton label="Loading vitals and care tasks..." />
                        ) : nurseObsQuery.isError && !nurseObsQuery.data ? (
                          <LoadError retry={() => void nurseObsQuery.refetch()} />
                        ) : !nurseObsQuery.data?.vitals.length ? (
                          <EmptyState
                            title="No nurse vitals recorded yet"
                            description="Vitals recorded by clinic nurses for this patient appear here in real time."
                          />
                        ) : (
                          <VitalsCards
                            observations={nurseObsQuery.data?.vitals ?? []}
                            showPatientHeader={false}
                          />
                        )}

                        <h4 style={{ marginTop: "1.25rem" }}>
                          Assigned Clinic Care Tasks{nurseObsQuery.data && ` (${nurseObsQuery.data.tasks.length})`}
                        </h4>
                        <div className="cs-record-list">
                          {(nurseObsQuery.data?.tasks ?? []).map((tk) => (
                            <article key={tk.id} className="cs-record-item">
                              <span className={`cs-badge ${tk.priority === "urgent" ? "cs-badge-warn" : ""}`}>
                                {tk.priority.toUpperCase()} · {tk.status.replace("_", " ")}
                              </span>
                              <div style={{ marginTop: "0.3rem" }}>
                                <strong>{tk.title}</strong>
                              </div>
                              {tk.completion_notes && (
                                <p className="cs-muted">
                                  Completed by {tk.completed_by_nurse_name}: {tk.completion_notes}
                                </p>
                              )}
                            </article>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeTab === "insurance" && activePatient && (
                      <DoctorInsurancePanel
                        clinicSlug={clinicSlug}
                        patientId={activePatient.patient_id}
                        patientName={activePatient.full_name}
                        onAfterClinicalUpdate={refreshLongitudinal}
                      />
                    )}

                    {activeTab === "v3ops" && activePatient && (
                      <DoctorV3OpsPanel
                        clinicSlug={clinicSlug}
                        patientId={activePatient.patient_id}
                        patientName={activePatient.full_name}
                      />
                    )}
                    </div>
                  </>
                ) : null}
                </div>
              </section>
            )}
          </>
        ) : null}

        <footer className="cs-zero-phi-note">{t("security.zeroPhiNotice")}</footer>
    </PortalShell>
  );
}
