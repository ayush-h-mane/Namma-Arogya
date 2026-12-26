/**
 * Hospital-grade XSS-safe printable document generator for Namma Arogya (Track B).
 *
 * Security invariants:
 * - Strictly escapes every string before rendering HTML (prevents XSS from clinician notes).
 * - Never writes PHI to browser storage (RAM-only print popup window).
 * - Never includes doctor-only `private_clinical_notes` in patient-printable summaries.
 */

import type {
  ClinicalPrescription,
  ClinicBill,
  LongitudinalSummary,
  PatientProfileResponse,
} from "./apiClient";
import { generateQrMatrix, qrMatrixToSvgPath } from "./qrCode";

function escapeHtml(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function openPrintDocument(title: string, bodyHtml: string): void {
  if (typeof window === "undefined") return;
  const printWin = window.open("", "_blank", "noopener,noreferrer,width=860,height=920");
  if (!printWin) return;

  const docHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: A4; margin: 15mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: "Segoe UI", "Noto Sans Kannada", -apple-system, BlinkMacSystemFont, sans-serif;
      color: #1f2925;
      background: #ffffff;
      line-height: 1.5;
      font-size: 13.5px;
    }
    .sheet { max-width: 760px; margin: 0 auto; }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      border-bottom: 2px solid #1e5c54;
      padding-bottom: 12px;
      margin-bottom: 18px;
    }
    .brand { font-size: 20px; font-weight: 700; color: #1e5c54; margin: 0; }
    .sub { color: #5a6560; font-size: 12px; margin: 2px 0 0; }
    .meta-box {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px 18px;
      background: #faf9f5;
      border: 1px solid #dedad0;
      border-radius: 6px;
      padding: 12px 14px;
      margin-bottom: 18px;
    }
    .meta-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #5a6560; }
    .meta-value { font-weight: 600; margin-top: 2px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.04em; }
    h2 { font-size: 15px; margin: 18px 0 8px; color: #1e5c54; border-bottom: 1px solid #e6e3da; padding-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { text-align: left; padding: 8px 10px; border: 1px solid #dedad0; vertical-align: top; }
    th { background: #f4f2eb; font-weight: 600; font-size: 12px; color: #2b3531; }
    .allergy-box {
      border: 1px solid #d9a7a2;
      background: #fdf3f2;
      color: #8c2f25;
      padding: 10px 12px;
      border-radius: 6px;
      margin-bottom: 14px;
    }
    .note-box {
      border-left: 3px solid #8a5a17;
      background: #fdf7eb;
      padding: 8px 12px;
      margin-top: 10px;
      font-size: 12.5px;
    }
    .id-card {
      max-width: 460px;
      margin: 24px auto;
      border: 1.5px solid #1e5c54;
      border-radius: 10px;
      padding: 20px;
      background: #faf9f5;
    }
    .id-card-body { display: flex; justify-content: space-between; align-items: center; gap: 18px; margin-top: 14px; }
    .id-code { font-size: 22px; font-weight: 700; color: #1e5c54; margin: 6px 0; }
    .footer {
      margin-top: 28px;
      padding-top: 10px;
      border-top: 1px solid #dedad0;
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: #5a6560;
    }
    .print-actions { margin-bottom: 16px; display: flex; gap: 10px; justify-content: flex-end; }
    .print-actions button {
      padding: 7px 14px;
      border-radius: 6px;
      border: 1px solid #1e5c54;
      background: #1e5c54;
      color: #ffffff;
      font-weight: 600;
      cursor: pointer;
    }
    @media print {
      body { padding: 0; }
      .print-actions { display: none; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="print-actions">
      <button type="button" onclick="window.print()">Print / Save PDF</button>
    </div>
    ${bodyHtml}
  </div>
</body>
</html>`;

  printWin.document.open();
  printWin.document.write(docHtml);
  printWin.document.close();
  printWin.focus();
}

export function printPrescriptionSheet(params: {
  prescription: ClinicalPrescription;
  patientName: string;
  patientId: string;
  doctorRegistrationNumber?: string;
  encounterDate?: string;
  chiefComplaint?: string;
}): void {
  const { prescription, patientName, patientId, doctorRegistrationNumber, encounterDate, chiefComplaint } =
    params;

  const rowsHtml = prescription.items
    .map(
      (item, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td><strong>${escapeHtml(item.medicine_name)}</strong></td>
        <td>${escapeHtml(item.dosage)}</td>
        <td>${escapeHtml(item.frequency)}</td>
        <td>${escapeHtml(item.duration)}</td>
        <td>${escapeHtml(item.instructions || "—")}</td>
      </tr>`,
    )
    .join("");

  const addendaHtml = prescription.addenda.length
    ? `<h2>Clinician Addenda</h2>${prescription.addenda
        .map(
          (ad) =>
            `<div class="note-box"><strong>${escapeHtml(ad.authoring_doctor_name)}</strong> (${escapeHtml(
              ad.authoring_clinic_name,
            )}) — <em>${escapeHtml(ad.reason)}</em>: ${escapeHtml(ad.correction_text)}</div>`,
        )
        .join("")}`
    : "";

  const issuedDate = encounterDate || (prescription.finalized_at ?? prescription.created_at).slice(0, 10);

  openPrintDocument(
    `Prescription — ${patientId}`,
    `
    <div class="header">
      <div>
        <p class="brand">Namma Arogya · ನಮ್ಮ ಆರೋಗ್ಯ</p>
        <p class="sub">${escapeHtml(prescription.authoring_clinic_name)}, ${escapeHtml(
          prescription.authoring_clinic_city,
        )}</p>
      </div>
      <div style="text-align:right">
        <div><strong>${escapeHtml(prescription.authoring_doctor_name)}</strong></div>
        <div class="sub">${escapeHtml(prescription.authoring_doctor_specialty)}${
          doctorRegistrationNumber ? ` · Reg: ${escapeHtml(doctorRegistrationNumber)}` : ""
        }</div>
        <div class="sub">Date: ${escapeHtml(issuedDate)} · Status: ${escapeHtml(
          prescription.status.toUpperCase(),
        )}</div>
      </div>
    </div>

    <div class="meta-box">
      <div>
        <div class="meta-label">Patient Name</div>
        <div class="meta-value">${escapeHtml(patientName)}</div>
      </div>
      <div>
        <div class="meta-label">Namma Arogya Patient ID</div>
        <div class="meta-value mono">${escapeHtml(patientId)}</div>
      </div>
      ${
        chiefComplaint
          ? `<div style="grid-column: 1 / -1">
              <div class="meta-label">Presenting Complaint / Visit Context</div>
              <div class="meta-value">${escapeHtml(chiefComplaint)}</div>
            </div>`
          : ""
      }
    </div>

    <h2>Rx — Prescribed Medications</h2>
    <table>
      <thead>
        <tr>
          <th style="width:36px">#</th>
          <th>Medicine</th>
          <th>Dosage</th>
          <th>Frequency</th>
          <th>Duration</th>
          <th>Instructions</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    ${
      prescription.notes
        ? `<div class="note-box"><strong>Clinical Notes &amp; Advice:</strong> ${escapeHtml(
            prescription.notes,
          )}</div>`
        : ""
    }
    ${addendaHtml}

    <div class="footer">
      <span>Generated from verified Namma Arogya read-only clinical records.</span>
      <span>Printed ${escapeHtml(new Date().toLocaleDateString())}</span>
    </div>
    `,
  );
}

export function printHealthSummarySheet(params: {
  patient: Pick<
    PatientProfileResponse,
    "full_name" | "namma_arogya_id" | "contact_number" | "permanent_address"
  >;
  summary: LongitudinalSummary;
  prescriptions: ClinicalPrescription[];
}): void {
  const { patient, summary, prescriptions } = params;

  const visitsHtml = summary.recent_encounter_headlines.length
    ? `<table>
        <thead>
          <tr><th>Date</th><th>Discipline</th><th>Chief Complaint</th><th>Doctor &amp; Clinic</th></tr>
        </thead>
        <tbody>
          ${summary.recent_encounter_headlines
            .map(
              (h) => `<tr>
                <td class="mono">${escapeHtml(h.encounter_date)}</td>
                <td>${escapeHtml(h.discipline)}</td>
                <td>${escapeHtml(h.chief_complaint)}</td>
                <td>${escapeHtml(h.doctor_name)} — ${escapeHtml(h.clinic_name)}</td>
              </tr>`,
            )
            .join("")}
        </tbody>
      </table>`
    : `<p class="sub">No finalized clinical visits recorded yet.</p>`;

  const rxRows = prescriptions
    .flatMap((rx) =>
      rx.items.map(
        (it) => `<tr>
          <td><strong>${escapeHtml(it.medicine_name)}</strong></td>
          <td>${escapeHtml(it.dosage)} · ${escapeHtml(it.frequency)} (${escapeHtml(it.duration)})</td>
          <td>${escapeHtml(rx.authoring_doctor_name)}, ${escapeHtml(rx.authoring_clinic_name)}</td>
        </tr>`,
      ),
    )
    .join("");

  openPrintDocument(
    `Health Summary — ${patient.namma_arogya_id}`,
    `
    <div class="header">
      <div>
        <p class="brand">Namma Arogya · ನಮ್ಮ ಆರೋಗ್ಯ</p>
        <p class="sub">Concise Longitudinal Health Summary (Read-Only Clinician Records)</p>
      </div>
      <div style="text-align:right">
        <div class="meta-label">Patient ID</div>
        <div class="meta-value mono" style="font-size:15px;color:#1e5c54">${escapeHtml(
          patient.namma_arogya_id,
        )}</div>
      </div>
    </div>

    <div class="meta-box">
      <div>
        <div class="meta-label">Patient Name</div>
        <div class="meta-value">${escapeHtml(patient.full_name)}</div>
      </div>
      <div>
        <div class="meta-label">Contact Number</div>
        <div class="meta-value">${escapeHtml(patient.contact_number)}</div>
      </div>
      <div style="grid-column: 1 / -1">
        <div class="meta-label">Permanent Address</div>
        <div class="meta-value">${escapeHtml(patient.permanent_address)}</div>
      </div>
    </div>

    <div class="allergy-box">
      <strong>Active Allergies:</strong> ${
        summary.active_allergies.length
          ? escapeHtml(summary.active_allergies.join(", "))
          : "None recorded"
      }
    </div>

    <div class="meta-box">
      <div>
        <div class="meta-label">Ongoing Conditions</div>
        <div class="meta-value">${
          summary.ongoing_conditions.length
            ? escapeHtml(summary.ongoing_conditions.join(", "))
            : "None recorded"
        }</div>
      </div>
      <div>
        <div class="meta-label">Surgeries</div>
        <div class="meta-value">${
          summary.recent_surgeries.length
            ? escapeHtml(summary.recent_surgeries.join(", "))
            : "None recorded"
        }</div>
      </div>
    </div>

    <h2>Recent Finalized Visits (${summary.total_finalized_encounters})</h2>
    ${visitsHtml}

    <h2>Recorded Prescriptions (${prescriptions.length})</h2>
    ${
      rxRows
        ? `<table><thead><tr><th>Medicine</th><th>Regimen</th><th>Prescriber</th></tr></thead><tbody>${rxRows}</tbody></table>`
        : `<p class="sub">No finalized prescriptions recorded yet.</p>`
    }

    <div class="footer">
      <span>Deterministic summary from finalized clinician records. Private doctor notes are never included.</span>
      <span>Printed ${escapeHtml(new Date().toLocaleDateString())}</span>
    </div>
    `,
  );
}

export function printPatientIdCard(params: { fullName: string; patientId: string }): void {
  const matrix = generateQrMatrix(params.patientId);
  const { viewBoxSize, pathData } = qrMatrixToSvgPath(matrix, 2);
  openPrintDocument(
    `Namma Arogya Patient ID — ${params.patientId}`,
    `
    <div class="id-card">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>
          <p class="brand" style="font-size:16px">Namma Arogya · ನಮ್ಮ ಆರೋಗ್ಯ</p>
          <p class="sub">Patient Health Identification Card</p>
        </div>
      </div>
      <div class="id-card-body">
        <div>
          <div class="meta-label">Patient Name</div>
          <div class="meta-value" style="font-size:15px">${escapeHtml(params.fullName)}</div>
          <div class="meta-label" style="margin-top:10px">Patient ID</div>
          <div class="id-code mono">${escapeHtml(params.patientId)}</div>
          <div class="sub">Present at participating clinics for audited record lookup.</div>
        </div>
        <svg width="108" height="108" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" role="img" aria-label="QR code for ${escapeHtml(
          params.patientId,
        )}" style="background:#fff;border:1px solid #dedad0;border-radius:6px;flex-shrink:0">
          <rect width="${viewBoxSize}" height="${viewBoxSize}" fill="#ffffff" />
          <path d="${pathData}" fill="#1f2925" />
        </svg>
      </div>
    </div>
    `,
  );
}

function formatInrPaise(paise: number): string {
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function printBillingReceiptSheet(bill: ClinicBill): void {
  const rowsHtml = bill.items
    .map(
      (item, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td><strong>${escapeHtml(item.description)}</strong><div class="sub">${escapeHtml(item.category.replace("_", " "))}</div></td>
        <td>${item.quantity}</td>
        <td>${escapeHtml(formatInrPaise(item.unit_price_paise))}</td>
        <td>${(item.gst_rate_bps / 100).toFixed(item.gst_rate_bps % 100 === 0 ? 0 : 2)}% (${escapeHtml(formatInrPaise(item.line_tax_paise))})</td>
        <td><strong>${escapeHtml(formatInrPaise(item.line_total_paise))}</strong></td>
      </tr>`,
    )
    .join("");

  const statusLabel =
    bill.payment_status === "paid"
      ? `PAID (${(bill.payment_method ?? "recorded").toUpperCase()})`
      : bill.payment_status === "void"
        ? "VOID / CANCELLED"
        : "UNPAID / DUE";

  openPrintDocument(
    `Receipt — ${bill.bill_number}`,
    `
    <div class="header">
      <div>
        <p class="brand">Namma Arogya · ನಮ್ಮ ಆರೋಗ್ಯ</p>
        <p class="sub">${escapeHtml(bill.clinic_name)} · ${escapeHtml(bill.clinic_city)}</p>
        ${bill.clinic_address_line ? `<p class="sub">${escapeHtml(bill.clinic_address_line)}</p>` : ""}
        ${bill.clinic_license_number ? `<p class="sub">Facility Lic: ${escapeHtml(bill.clinic_license_number)}</p>` : ""}
      </div>
      <div style="text-align:right">
        <div class="meta-label">Tax Invoice / Receipt</div>
        <div class="meta-value mono">${escapeHtml(bill.bill_number)}</div>
        <div class="sub">${escapeHtml(statusLabel)}</div>
      </div>
    </div>

    ${
      bill.payment_status === "void"
        ? `<div class="allergy-box"><strong>VOID RECEIPT:</strong> ${escapeHtml(bill.void_reason ?? "Voided at clinic desk")}</div>`
        : ""
    }

    <div class="meta-box">
      <div>
        <div class="meta-label">Patient</div>
        <div class="meta-value">${escapeHtml(bill.patient_name)}</div>
        <div class="sub mono">${escapeHtml(bill.patient_namma_arogya_id)}</div>
      </div>
      <div>
        <div class="meta-label">Issued &amp; Payment Info</div>
        <div class="meta-value">${escapeHtml(new Date(bill.created_at).toLocaleString())}</div>
        <div class="sub">${
          bill.paid_at
            ? `Paid ${escapeHtml(new Date(bill.paid_at).toLocaleString())}${bill.payment_reference ? ` · Ref: ${escapeHtml(bill.payment_reference)}` : ""}`
            : `Status: ${escapeHtml(bill.payment_status.toUpperCase())}`
        }</div>
      </div>
    </div>

    <h2>Itemized Services &amp; Charges</h2>
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Service Description</th>
          <th>Qty</th>
          <th>Unit Rate</th>
          <th>GST</th>
          <th>Amount</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    <table style="margin-top:14px">
      <tbody>
        <tr><td>Subtotal</td><td style="text-align:right">${escapeHtml(formatInrPaise(bill.subtotal_paise))}</td></tr>
        <tr><td>GST Total</td><td style="text-align:right">${escapeHtml(formatInrPaise(bill.tax_paise))}</td></tr>
        <tr><td>Discount</td><td style="text-align:right">-${escapeHtml(formatInrPaise(bill.discount_paise))}</td></tr>
        <tr><td><strong>Grand Total (INR)</strong></td><td style="text-align:right"><strong>${escapeHtml(formatInrPaise(bill.total_paise))}</strong></td></tr>
      </tbody>
    </table>

    ${bill.notes ? `<div class="note-box"><strong>Desk Note:</strong> ${escapeHtml(bill.notes)}</div>` : ""}

    <div class="footer">
      <span>Non-PHI itemized receipt issued via Namma Arogya (${escapeHtml(bill.created_by_role.replace("_", " "))}).</span>
      <span>Printed ${escapeHtml(new Date().toLocaleDateString())}</span>
    </div>
    `,
  );
}
