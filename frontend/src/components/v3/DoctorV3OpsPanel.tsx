import { DraftForm } from "../DraftForm";
import { LoadError } from "../LoadError";
import { InlineSkeleton } from "../InlineSkeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { EmptyState } from "../EmptyState";
import { ToastBanner } from "../ToastBanner";
import { ApiProblemError } from "../../lib/apiClient";
import { queryKeys } from "../../lib/queryKeys";
import {
  doctorV3Api,
  type EmergencyUrgency,
} from "../../lib/v3ApiClient";

interface DoctorV3OpsPanelProps {
  clinicSlug: string;
  patientId: string;
  patientName: string;
}

export function DoctorV3OpsPanel({
  clinicSlug,
  patientId,
  patientName,
}: DoctorV3OpsPanelProps) {
  const queryClient = useQueryClient();

  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // OTP & Emergency Override state
  const [otpInput, setOtpInput] = useState("");
  const [urgency, setUrgency] = useState<EmergencyUrgency>("trauma");
  const [overrideReason, setOverrideReason] = useState("");

  // Admission state
  const [admitWard, setAdmitWard] = useState("General Ward A");
  const [admitBedId, setAdmitBedId] = useState("");
  const [admitReason, setAdmitReason] = useState("");
  const [dischargeNotesMap, setDischargeNotesMap] = useState<Record<string, string>>({});

  // Rx template state
  const [tplName, setTplName] = useState("");
  const [tplSpecialty, setTplSpecialty] = useState("");
  const [tplNotes, setTplNotes] = useState("");
  const [tplMedName, setTplMedName] = useState("");
  const [tplDosage, setTplDosage] = useState("500mg");
  const [tplFreq, setTplFreq] = useState("1-0-1");
  const [tplDur, setTplDur] = useState("5 days");

  // Referral state
  const [refSpecialty, setRefSpecialty] = useState("");
  const [refUrgency, setRefUrgency] = useState<"routine" | "urgent" | "emergency">("routine");
  const [refReason, setRefReason] = useState("");

  const bedsQuery = useQuery({
    queryKey: queryKeys.doctor.beds(clinicSlug),
    queryFn: ({ signal }) => doctorV3Api.listBeds(clinicSlug, signal),
    retry: false,
  });

  const admissionsQuery = useQuery({
    queryKey: queryKeys.doctor.admissions(clinicSlug),
    queryFn: ({ signal }) => doctorV3Api.listAdmissions(clinicSlug, signal),
    retry: false,
  });

  const templatesQuery = useQuery({
    queryKey: queryKeys.doctor.templates(clinicSlug),
    queryFn: ({ signal }) => doctorV3Api.listTemplates(clinicSlug, signal),
    retry: false,
  });

  const referralsQuery = useQuery({
    queryKey: queryKeys.doctor.referrals(clinicSlug),
    queryFn: ({ signal }) => doctorV3Api.listReferrals(clinicSlug, signal),
    retry: false,
  });

  const subsQuery = useQuery({
    queryKey: queryKeys.doctor.substitutions(clinicSlug),
    queryFn: ({ signal }) => doctorV3Api.listSubstitutions(clinicSlug, signal),
    retry: false,
  });

  const escalationsQuery = useQuery({
    queryKey: queryKeys.doctor.escalations(clinicSlug),
    queryFn: ({ signal }) => doctorV3Api.listEscalations(clinicSlug, signal),
    retry: false,
  });

  const requestOtpMutation = useMutation({
    mutationFn: () => doctorV3Api.requestConsentOtp(clinicSlug, patientId, "consultation_write"),
    onSuccess: (res) => {
      setActionError(null);
      setFeedback(
        `Sent 6-digit write-consent OTP to ${patientName}'s Patient Portal (expires ${new Date(res.expires_at).toLocaleTimeString()}).`,
      );
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to request OTP.");
    },
  });

  const verifyOtpMutation = useMutation({
    mutationFn: () => doctorV3Api.verifyConsentOtp(clinicSlug, patientId, otpInput.trim()),
    onSuccess: (res) => {
      setActionError(null);
      setFeedback(
        `Write-consent OTP verified until ${new Date(res.session_expires_at).toLocaleTimeString()}.`,
      );
      setOtpInput("");
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Invalid consent OTP.");
    },
  });

  const overrideMutation = useMutation({
    mutationFn: () =>
      doctorV3Api.createEmergencyOverride(clinicSlug, patientId, {
        clinical_urgency: urgency,
        override_reason: overrideReason.trim(),
      }),
    onSuccess: (ov) => {
      setActionError(null);
      setFeedback(
        `Emergency override logged (${ov.clinical_urgency}) until ${new Date(ov.session_expires_at).toLocaleTimeString()}.`,
      );
      setOverrideReason("");
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to log override.");
    },
  });

  const admitMutation = useMutation({
    mutationFn: () =>
      doctorV3Api.createAdmission(clinicSlug, patientId, {
        bed_id: admitBedId || null,
        ward_name: admitWard.trim(),
        admission_reason: admitReason.trim(),
      }),
    onSuccess: (adm) => {
      setActionError(null);
      setFeedback(`Admitted ${adm.patient_name} to ${adm.ward_name}.`);
      setAdmitReason("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.doctor.admissions(clinicSlug) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.doctor.beds(clinicSlug) });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to admit patient.");
    },
  });

  const dischargeMutation = useMutation({
    mutationFn: (admissionId: string) =>
      doctorV3Api.dischargeAdmission(
        clinicSlug,
        admissionId,
        dischargeNotesMap[admissionId] ?? "Discharged in stable condition.",
      ),
    onSuccess: (adm) => {
      setActionError(null);
      setFeedback(`Discharged ${adm.patient_name}.`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.doctor.admissions(clinicSlug) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.doctor.beds(clinicSlug) });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to discharge patient.");
    },
  });

  const createTemplateMutation = useMutation({
    mutationFn: () =>
      doctorV3Api.createTemplate(clinicSlug, {
        template_name: tplName.trim(),
        specialty: tplSpecialty.trim(),
        notes: tplNotes.trim(),
        items: [
          {
            medicine_name: tplMedName.trim(),
            dosage: tplDosage.trim(),
            frequency: tplFreq.trim(),
            duration: tplDur.trim(),
            instructions: "After food",
          },
        ],
      }),
    onSuccess: (tpl) => {
      setActionError(null);
      setFeedback(`Saved reusable Rx template "${tpl.template_name}".`);
      setTplName("");
      setTplMedName("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.doctor.templates(clinicSlug) });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to save Rx template.");
    },
  });

  const deleteTemplateMutation = useMutation({
    mutationFn: (id: string) => doctorV3Api.deleteTemplate(clinicSlug, id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.doctor.templates(clinicSlug) });
    },
  });

  const createReferralMutation = useMutation({
    mutationFn: () =>
      doctorV3Api.createReferral(clinicSlug, patientId, {
        to_clinic_id: null,
        target_specialty: refSpecialty.trim(),
        urgency: refUrgency,
        reason: refReason.trim(),
      }),
    onSuccess: (rf) => {
      setActionError(null);
      setFeedback(`Created ${rf.urgency} referral to ${rf.target_specialty}.`);
      setRefSpecialty("");
      setRefReason("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.doctor.referrals(clinicSlug) });
    },
    onError: (err) => {
      setFeedback(null);
      setActionError(err instanceof ApiProblemError ? err.detail : "Unable to create referral.");
    },
  });

  const reviewSubMutation = useMutation({
    mutationFn: (p: { id: string; decision: "approved" | "rejected" }) =>
      doctorV3Api.reviewSubstitution(clinicSlug, p.id, {
        decision: p.decision,
        reviewer_notes: p.decision === "approved" ? "Approved equivalent" : "Maintain original",
      }),
    onSuccess: (sub) => {
      setActionError(null);
      setFeedback(`Substitution ${sub.original_medicine} -> ${sub.proposed_medicine} ${sub.status}.`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.doctor.substitutions(clinicSlug) });
    },
  });

  return (
    <div style={{ marginTop: "1rem", display: "grid", gap: "1.1rem" }} data-testid="doctor-v3-ops-panel">
      {feedback && (
        <ToastBanner tone="info" message={feedback} onDismiss={() => setFeedback(null)} />
      )}
      {actionError && (
        <ToastBanner tone="error" message={actionError} onDismiss={() => setActionError(null)} />
      )}

      <section className="cs-record-item">
        <h3 style={{ marginTop: 0 }}>Write-Consent OTP &amp; Emergency Override — {patientName}</h3>
        <div className="cs-action-row" style={{ marginBottom: "0.75rem" }}>
          <button
            type="button"
            className="cs-btn cs-btn-secondary"
            disabled={requestOtpMutation.isPending}
            onClick={() => requestOtpMutation.mutate()}
          >
            Request 6-Digit Consent OTP
          </button>
          <form
            className="cs-inline-form"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              verifyOtpMutation.mutate();
            }}
          >
            <input
              pattern="\d{6}"
              required
              placeholder="6-digit OTP"
              value={otpInput}
              onChange={(e) => setOtpInput(e.target.value)}
            />
            <button type="submit" className="cs-btn cs-btn-primary">
              Verify OTP
            </button>
          </form>
        </div>

        <DraftForm
          draft="emergency" clinic={clinicSlug} context={patientId}
          fields={{
            urgency: [urgency, setUrgency],
            overrideReason: [overrideReason, setOverrideReason],
          }}
          className="cs-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            overrideMutation.mutate();
          }}
        >
          <div className="cs-grid-2">
            <label className="cs-field">
              <span>Emergency Override Urgency</span>
              <select
                value={urgency}
                onChange={(e) => setUrgency(e.target.value as EmergencyUrgency)}
              >
                <option value="trauma">Trauma</option>
                <option value="life_threatening">Life Threatening</option>
                <option value="unconscious">Unconscious Patient</option>
                <option value="other_emergency">Other Emergency</option>
              </select>
            </label>
            <label className="cs-field">
              <span>Audited Emergency Reason (min 10 chars)</span>
              <input
                required
                minLength={10}
                placeholder="Acute trauma admission; family notified."
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
              />
            </label>
          </div>
          <button type="submit" className="cs-btn cs-btn-danger" disabled={overrideMutation.isPending}>
            Log Immutable Emergency Override
          </button>
        </DraftForm>
      </section>

      <section className="cs-record-item">
        <h3 style={{ marginTop: 0 }}>Inpatient Admissions &amp; Ward Beds</h3>
        <DraftForm
          draft="admit" clinic={clinicSlug} context={patientId}
          fields={{
            admitWard: [admitWard, setAdmitWard],
            admitBedId: [admitBedId, setAdmitBedId],
            admitReason: [admitReason, setAdmitReason],
          }}
          className="cs-form"
          style={{ marginBottom: "0.9rem" }}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            admitMutation.mutate();
          }}
        >
          <div className="cs-grid-2">
            <label className="cs-field">
              <span>Ward Name</span>
              <input required minLength={2} value={admitWard} onChange={(e) => setAdmitWard(e.target.value)} />
            </label>
            <label className="cs-field">
              <span>Assign Available Bed (optional)</span>
              <select value={admitBedId} onChange={(e) => setAdmitBedId(e.target.value)}>
                <option value="">No specific bed</option>
                {(bedsQuery.data?.items ?? [])
                  .filter((b) => b.status === "available")
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bed_code} — {b.ward_name} ({b.bed_type})
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <label className="cs-field">
            <span>Admission reason</span>
            <input
              required
              minLength={5}
              placeholder="Orthopedic observation following stabilization"
              value={admitReason}
              onChange={(e) => setAdmitReason(e.target.value)}
            />
          </label>
          <button type="submit" className="cs-btn cs-btn-primary" disabled={admitMutation.isPending}>
            Admit {patientName}
          </button>
        </DraftForm>

        {admissionsQuery.isLoading ? (
          <InlineSkeleton label="Loading records..." />
        ) : admissionsQuery.isError && !admissionsQuery.data ? (
          <LoadError retry={() => void admissionsQuery.refetch()} />
        ) : (admissionsQuery.data?.items ?? []).length === 0 ? (
          <p className="cs-muted">No clinic admissions recorded.</p>
        ) : (
          <div className="cs-record-list">
            {admissionsQuery.data!.items.map((adm) => (
              <article key={adm.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>{adm.patient_name}</strong> ({adm.patient_namma_arogya_id}) ·{" "}
                    {adm.ward_name} {adm.bed_code ? `(${adm.bed_code})` : ""}
                    <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                      {adm.admission_reason}
                    </div>
                  </div>
                  <span className="cs-status-pill">{adm.status}</span>
                </div>
                {adm.status === "admitted" && (
                  <DraftForm
                    draft="discharge" clinic={clinicSlug} context={JSON.stringify([adm.patient_id, adm.id])}
                    fields={{ notes: [dischargeNotesMap[adm.id] ?? "", (value: string) =>
                      setDischargeNotesMap((prev) => ({ ...prev, [adm.id]: value }))] }}
                    className="cs-inline-form"
                    style={{ marginTop: "0.5rem" }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      if ((e.nativeEvent as SubmitEvent).submitter) dischargeMutation.mutate(adm.id);
                    }}
                  >
                    <input
                      placeholder="Discharge notes"
                      onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
                      value={dischargeNotesMap[adm.id] ?? ""}
                      onChange={(e) =>
                        setDischargeNotesMap((prev) => ({ ...prev, [adm.id]: e.target.value }))
                      }
                    />
                    <button
                      type="submit"
                      className="cs-btn cs-btn-secondary"
                      disabled={dischargeMutation.isPending}
                    >
                      Discharge Patient
                    </button>
                  </DraftForm>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="cs-record-item">
        <h3 style={{ marginTop: 0 }}>Reusable Prescription Templates &amp; Specialist Referrals</h3>
        <DraftForm
          draft="template" clinic={clinicSlug} context={patientId}
          fields={{
            tplName: [tplName, setTplName],
            tplMedName: [tplMedName, setTplMedName],
            tplDosage: [tplDosage, setTplDosage],
            tplDur: [tplDur, setTplDur],
            tplFreq: [tplFreq, setTplFreq],
            tplSpecialty: [tplSpecialty, setTplSpecialty],
            tplNotes: [tplNotes, setTplNotes],
          }}
          className="cs-form"
          style={{ marginBottom: "0.9rem" }}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            createTemplateMutation.mutate();
          }}
        >
          <div className="cs-grid-2">
            <label className="cs-field">
              <span>Template name</span>
              <input
                required
                minLength={2}
                placeholder="Post-Fracture Analgesic Kit"
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
              />
            </label>
            <label className="cs-field">
              <span>Medicine</span>
              <input
                required
                minLength={2}
                placeholder="Paracetamol 650mg"
                value={tplMedName}
                onChange={(e) => setTplMedName(e.target.value)}
              />
            </label>
            <label className="cs-field">
              <span>Dosage / Frequency</span>
              <input value={tplDosage} onChange={(e) => setTplDosage(e.target.value)} />
            </label>
            <label className="cs-field">
              <span>Duration</span>
              <input value={tplDur} onChange={(e) => setTplDur(e.target.value)} />
            </label>
          </div>
          <div className="cs-grid-2">
            <label className="cs-field">
              <span>Frequency</span>
              <input value={tplFreq} onChange={(e) => setTplFreq(e.target.value)} />
            </label>
            <label className="cs-field">
              <span>Specialty / Notes</span>
              <input
                placeholder="Orthopedics"
                value={tplSpecialty}
                onChange={(e) => {
                  setTplSpecialty(e.target.value);
                  setTplNotes(e.target.value);
                }}
              />
            </label>
          </div>
          <button type="submit" className="cs-btn cs-btn-secondary">
            Save Rx Template
          </button>
        </DraftForm>

        {(templatesQuery.data?.items ?? []).map((tpl) => (
          <div key={tpl.id} className="cs-member-row" style={{ marginBottom: "0.45rem" }}>
            <div>
              <strong>{tpl.template_name}</strong> ({tpl.items.length} med(s))
            </div>
            <button
              type="button"
              className="cs-btn cs-btn-quiet"
              onClick={() => deleteTemplateMutation.mutate(tpl.id)}
            >
              Delete
            </button>
          </div>
        ))}

        <DraftForm
          draft="referral" clinic={clinicSlug} context={patientId}
          fields={{
            refSpecialty: [refSpecialty, setRefSpecialty],
            refUrgency: [refUrgency, setRefUrgency],
            refReason: [refReason, setRefReason],
          }}
          className="cs-form"
          style={{ marginTop: "1rem" }}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            createReferralMutation.mutate();
          }}
        >
          <div className="cs-grid-2">
            <label className="cs-field">
              <span>Target Specialist</span>
              <input
                required
                minLength={2}
                placeholder="Orthopedics"
                value={refSpecialty}
                onChange={(e) => setRefSpecialty(e.target.value)}
              />
            </label>
            <label className="cs-field">
              <span>Urgency</span>
              <select
                value={refUrgency}
                onChange={(e) =>
                  setRefUrgency(e.target.value as "routine" | "urgent" | "emergency")
                }
              >
                <option value="routine">Routine</option>
                <option value="urgent">Urgent</option>
                <option value="emergency">Emergency</option>
              </select>
            </label>
          </div>
          <label className="cs-field">
            <span>Referral reason</span>
            <input
              required
              minLength={5}
              value={refReason}
              onChange={(e) => setRefReason(e.target.value)}
            />
          </label>
          <button type="submit" className="cs-btn cs-btn-secondary">
            Send Specialist Referral
          </button>
        </DraftForm>

        {(referralsQuery.data?.items ?? []).length > 0 && (
          <div style={{ marginTop: "0.75rem" }}>
            {referralsQuery.data!.items.map((rf) => (
              <div key={rf.id} className="cs-member-row" style={{ marginBottom: "0.4rem" }}>
                <div>
                  <strong>{rf.target_specialty}</strong> ({rf.patient_name}) · {rf.status}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="cs-record-item">
        <h3 style={{ marginTop: 0 }}>
          Pharmacy Substitutions ({subsQuery.data?.items.length ?? 0}) &amp; Nurse Escalations (
          {escalationsQuery.data?.items.length ?? 0})
        </h3>
        {subsQuery.isLoading ? (
          <InlineSkeleton label="Loading records..." />
        ) : subsQuery.isError && !subsQuery.data ? (
          <LoadError retry={() => void subsQuery.refetch()} />
        ) : (subsQuery.data?.items ?? []).length === 0 ? (
          <EmptyState
            title="No pending pharmacy substitution requests"
            description="Generic substitution requests sent by clinic pharmacists appear here for approval."
          />
        ) : (
          <div className="cs-record-list">
            {subsQuery.data!.items.map((sub) => (
              <article key={sub.id} className="cs-record-item">
                <div className="cs-record-header">
                  <div>
                    <strong>
                      {sub.original_medicine} &rarr; {sub.proposed_medicine}
                    </strong>
                    <div className="cs-muted" style={{ fontSize: "0.84rem" }}>
                      {sub.reason}
                    </div>
                  </div>
                  <span className="cs-status-pill">{sub.status}</span>
                </div>
                {sub.status === "pending" && (
                  <div className="cs-action-row" style={{ marginTop: "0.45rem" }}>
                    <button
                      type="button"
                      className="cs-btn cs-btn-secondary"
                      onClick={() => reviewSubMutation.mutate({ id: sub.id, decision: "approved" })}
                    >
                      Approve Substitution
                    </button>
                    <button
                      type="button"
                      className="cs-btn cs-btn-quiet"
                      onClick={() => reviewSubMutation.mutate({ id: sub.id, decision: "rejected" })}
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
  );
}
