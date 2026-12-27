import { within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearAuthMemory, setAuthSessionState } from "../lib/authMemory";
import { initI18n } from "../lib/i18n";
import { createNammaArogyaQueryClient } from "../lib/queryClient";
import { createSecurityChannelController } from "../lib/securityChannel";
import { PatientPortalPage } from "../pages/PatientPortalPage";
import { PatientRegisterPage } from "../pages/PatientRegisterPage";

const SYNTHETIC_PROFILE = {
  patient_id: "01944f66-1111-7bbb-8ccc-111111111111",
  user_id: "01944f66-2222-7bbb-8ccc-222222222222",
  namma_arogya_id: "NA-7K4M-9P2X-Q",
  full_name: "Ananya Synthetic",
  email: "ananya.synthetic@nammaarogya.example.com",
  contact_number: "+919876543210",
  permanent_address: "14 Synthetic Cross, Indiranagar, Bengaluru 560038",
  preferred_locale: "en" as const,
  status: "active",
  created_at: "2026-12-19T00:00:00Z",
  updated_at: "2026-12-19T00:00:00Z",
  clinical_records_read_only: true,
  consents: [
    {
      consent_type: "dpdp_registration",
      consent_version: "v1.0-synthetic",
      accepted: true,
      accepted_at: "2026-12-19T00:00:00Z",
    },
  ],
};

describe("Namma Arogya V1 Slice 1 — Patient Registration & Patient Portal Profile", () => {
  beforeEach(() => {
    initI18n();
    clearAuthMemory();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearAuthMemory();
  });

  it("renders /register with Namma Arogya branding, zero Aadhaar input, and handles pending verification", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session_active: false,
          email_verification_required: true,
          access_token: null,
          session_binding_token: null,
          token_type: "bearer",
          expires_in: null,
          aal: null,
          active_clinic_id: null,
          active_clinic_session_version: 0,
          patient: SYNTHETIC_PROFILE,
          message: "Registration complete. Confirm your email before signing in.",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { container } = render(
      <MemoryRouter initialEntries={["/register"]}>
        <Routes>
          <Route path="/register" element={<PatientRegisterPage />} />
          <Route path="/login" element={<div>Login Page</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Namma Arogya" })).toBeInTheDocument();
    // Strictly zero Aadhaar input in the DOM
    expect(container.querySelector("input[name*='aadhaar' i]")).toBeNull();
    expect(screen.queryByLabelText(/aadhaar/i)).toBeNull();

    fireEvent.change(container.querySelector("input[name='full_name']")!, {
      target: { value: "Ananya Synthetic" },
    });
    fireEvent.change(container.querySelector("input[name='email']")!, {
      target: { value: "ananya.synthetic@nammaarogya.example.com" },
    });
    fireEvent.change(container.querySelector("input[name='contact_number']")!, {
      target: { value: "+91 98765 43210" },
    });
    fireEvent.change(container.querySelector("textarea[name='permanent_address']")!, {
      target: { value: "14 Synthetic Cross, Indiranagar, Bengaluru 560038" },
    });
    fireEvent.change(container.querySelector("input[name='password']")!, {
      target: { value: "SyntheticStrongPass!2026" },
    });
    fireEvent.click(container.querySelector("input[name='dpdp_consent_accepted']")!);
    fireEvent.click(screen.getByRole("button", { name: /register & generate patient id/i }));

    await waitFor(() => {
      expect(screen.getByTestId("generated-namma-arogya-id")).toHaveTextContent("NA-7K4M-9P2X-Q");
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    expect(String(firstCall?.[0])).toContain("/api/v1/auth/patient/register");
    expect(JSON.parse(String(firstCall?.[1]?.body))).not.toHaveProperty("aadhaar");
  });

  it("renders /portal/profile with immutable Patient ID, read-only clinical notice, and demographic updates", async () => {
    setAuthSessionState({
      accessToken: "synthetic-ram-jwt",
      sessionBindingToken: "csb1.synthetic.binding",
      aal: "aal1",
      mfaRequired: false,
      activeClinicId: null,
      activeClinicSessionVersion: 0,
    });

    const updatedProfile = {
      ...SYNTHETIC_PROFILE,
      full_name: "Ananya R. Synthetic",
      permanent_address: "42 Synthetic Residency, Jayanagar, Bengaluru 560041",
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/portal/profile") && init?.method === "PATCH") {
        return new Response(JSON.stringify(updatedProfile), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/portal/profile")) {
        return new Response(JSON.stringify(SYNTHETIC_PROFILE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/portal/records")) {
        return new Response(
          JSON.stringify({
            patient_id: SYNTHETIC_PROFILE.patient_id,
            namma_arogya_id: SYNTHETIC_PROFILE.namma_arogya_id,
            clinical_records_read_only: true,
            summary: {
              generated_mode: "deterministic_structured_rollup",
              active_allergies: ["Penicillin"],
              ongoing_conditions: ["Seasonal allergic rhinitis"],
              recent_surgeries: ["Appendectomy (2023-06-15)"],
              recent_surgeries_count: 1,
              active_prescriptions_count: 1,
              total_finalized_encounters: 1,
              last_encounter_at: "2026-12-24T18:00:00Z",
              recent_encounter_headlines: [
                {
                  encounter_id: "66666666-6666-4666-8666-666666666666",
                  encounter_date: "2026-12-24",
                  discipline: "medical",
                  clinic_name: "Indiranagar General Clinic",
                  doctor_name: "Dr. Vikram Rao",
                  chief_complaint: "Seasonal cough",
                  status: "finalized",
                },
              ],
            },
            history_entries: [],
            surgeries: [],
            encounters: [],
            prescriptions: [],
            appointments: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/portal/access-logs")) {
        return new Response(
          JSON.stringify({
            patient_id: SYNTHETIC_PROFILE.patient_id,
            active_grants: [
              {
                grant_id: "44444444-4444-4444-8444-444444444444",
                clinic_id: "11111111-1111-4111-8111-111111111111",
                clinic_name: "Indiranagar General Clinic",
                clinic_city: "Bengaluru",
                doctor_name: "Dr. Vikram Rao",
                doctor_registration_number: "KMC-SYNTH-2026-001",
                doctor_specialty: "General Medicine",
                grant_source: "exact_patient_id_lookup",
                granted_at: "2026-12-24T18:00:00Z",
                expires_at: "2026-12-25T18:00:00Z",
                revoked_at: null,
              },
            ],
            access_logs: [
              {
                audit_id: "55555555-5555-4555-8555-555555555555",
                occurred_at: "2026-12-24T18:01:00Z",
                action: "doctor.patient.lookup",
                outcome: "success",
                doctor_name: "Dr. Vikram Rao",
                doctor_registration_number: "KMC-SYNTH-2026-001",
                doctor_specialty: "General Medicine",
                clinic_name: "Indiranagar General Clinic",
                clinic_city: "Bengaluru",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const qc = createNammaArogyaQueryClient();
    const channel = createSecurityChannelController(qc);

    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/portal/profile"]}>
          <Routes>
            <Route
              path="/portal/*"
              element={<PatientPortalPage securityChannel={channel} />}
            />
            <Route path="/login" element={<div>Login Page</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("portal-namma-arogya-id")).toHaveTextContent("NA-7K4M-9P2X-Q");
    });

    // Patient ID has no editable input; read-only clinical records notice is prominently rendered
    expect(container.querySelector("input[name='namma_arogya_id']")).toBeNull();
    expect(screen.getByTestId("clinical-readonly-notice")).toHaveTextContent(
      /clinician-authored medical records are read-only/i,
    );

    // Save button must NOT be rendered in view mode before clicking Edit Profile
    expect(screen.queryByTestId("save-profile-btn")).toBeNull();
    fireEvent.click(screen.getByTestId("edit-profile-btn"));

    // Save button must remain hidden until the user actually edits a field or photo
    expect(screen.queryByTestId("save-profile-btn")).toBeNull();

    fireEvent.change(container.querySelector("input[name='full_name']")!, {
      target: { value: "Ananya R. Synthetic" },
    });
    fireEvent.change(container.querySelector("textarea[name='permanent_address']")!, {
      target: { value: "42 Synthetic Residency, Jayanagar, Bengaluru 560041" },
    });

    const saveBtn = screen.getByTestId("save-profile-btn");
    expect(saveBtn).toHaveTextContent(/save updated profile/i);
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByText(/profile updated and audited successfully/i)).toBeInTheDocument();
    });

    // Toast has working x dismiss button
    fireEvent.click(screen.getByTestId("toast-close-btn"));
    expect(screen.queryByTestId("patient-profile-saved-toast")).toBeNull();

    expect(screen.queryByTestId("patient-concise-summary")).toBeNull();
    fireEvent.click(within(screen.getByTestId("portal-sidebar")).getByRole("button", { name: /^summary$/i }));
    await waitFor(() => {
      expect(screen.queryByTestId("patient-id-qr")).toBeNull();
      expect(screen.queryByLabelText("Health record snapshot")).toBeNull();
      expect(screen.getByTestId("patient-concise-summary")).toHaveTextContent("Penicillin");
    });

    fireEvent.click(screen.getByRole("button", { name: /who viewed my record/i }));
    await waitFor(() => {
      expect(screen.getByTestId("patient-access-transparency")).toHaveTextContent(
        "Dr. Vikram Rao",
      );
    });

    const patchCall = fetchMock.mock.calls.find(
      (c) => String(c[0]).includes("/api/v1/portal/profile") && c[1]?.method === "PATCH",
    );
    expect(patchCall).toBeDefined();

    channel.destroy();
  });
});
