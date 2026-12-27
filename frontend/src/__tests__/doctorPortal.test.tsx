import { within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "../lib/i18n";
import { createNammaArogyaQueryClient } from "../lib/queryClient";
import { createSecurityChannelController } from "../lib/securityChannel";
import { DoctorClinicSelectPage } from "../pages/DoctorClinicSelectPage";
import { DoctorPortalPage } from "../pages/DoctorPortalPage";

const DOCTOR_ME_RESPONSE = {
  user_id: "doc_1",
  email: "dr.vikram.synthetic@nammaarogya.example.com",
  status: "active",
  is_platform_admin: false,
  aal: "aal1",
  mfa_enforced_by_role: false,
  mfa_required: false,
  idle_timeout_minutes: 30,
  profile: {
    full_name: "Dr. Vikram Rao (Synthetic)",
    preferred_locale: "en",
    timezone: "Asia/Kolkata",
    avatar_storage_path: null,
  },
  clinic_context: {
    active_clinic_id: "11111111-1111-4111-8111-111111111111",
    active_clinic_session_version: 1,
    active_clinic_switched_at: "2026-12-24T18:00:00Z",
  },
  memberships: [],
  is_verified_doctor: true,
  doctor_profile: {
    user_id: "doc_1",
    full_name: "Dr. Vikram Rao (Synthetic)",
    registration_number: "KMC-SYNTH-2026-001",
    discipline: "medical",
    specialty: "General Medicine",
    verification_status: "verified",
  },
  doctor_memberships: [
    {
      membership_id: "m1",
      clinic_id: "11111111-1111-4111-8111-111111111111",
      clinic_slug: "indiranagar-general",
      clinic_code: "NA-IND-01",
      clinic_name: "Indiranagar General Clinic",
      city: "Bengaluru",
      state: "Karnataka",
      clinic_status: "active",
      membership_status: "active",
      role_code: "doctor",
    },
    {
      membership_id: "m2",
      clinic_id: "22222222-2222-4222-8222-222222222222",
      clinic_slug: "jayanagar-dental",
      clinic_code: "NA-JAY-02",
      clinic_name: "Jayanagar Dental Studio",
      city: "Bengaluru",
      state: "Karnataka",
      clinic_status: "active",
      membership_status: "active",
      role_code: "doctor",
    },
  ],
  doctor_active_session: {
    clinic_id: "11111111-1111-4111-8111-111111111111",
    clinic_slug: "indiranagar-general",
    clinic_code: "NA-IND-01",
    clinic_name: "Indiranagar General Clinic",
    city: "Bengaluru",
    state: "Karnataka",
    session_version: 1,
    acquired_at: "2026-12-24T18:00:00Z",
    last_seen_at: "2026-12-24T18:00:00Z",
    expires_at: "2026-12-24T18:30:00Z",
  },
};

describe("Namma Arogya V1 Slice 2 — Doctor Clinic Session & Conflict UI", () => {
  beforeEach(() => {
    initI18n();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("displays HTTP 409 ACTIVE_CLINIC_SESSION_EXISTS conflict banner when starting Clinic B while Clinic A is active", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify(DOCTOR_ME_RESPONSE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "ACTIVE_CLINIC_SESSION_EXISTS",
            title: "Another clinic session is already active",
            status: 409,
            detail:
              "You already have an active clinic session at Indiranagar General Clinic. End that clinic session before signing into another clinic.",
            active_clinic_id: "11111111-1111-4111-8111-111111111111",
            active_clinic_slug: "indiranagar-general",
            active_clinic_name: "Indiranagar General Clinic",
            expires_at: "2026-12-24T18:30:00Z",
          }),
          { status: 409, headers: { "Content-Type": "application/problem+json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(DOCTOR_ME_RESPONSE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const qc = createNammaArogyaQueryClient();
    const channel = createSecurityChannelController(qc);

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/doctor/select-clinic"]}>
          <Routes>
            <Route
              path="/doctor/select-clinic"
              element={<DoctorClinicSelectPage securityChannel={channel} />}
            />
            <Route
              path="/c/:clinicSlug/*"
              element={<DoctorPortalPage securityChannel={channel} />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Jayanagar Dental Studio")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /start clinic session/i }));

    await waitFor(() => {
      expect(screen.getByTestId("doctor-clinic-conflict")).toBeInTheDocument();
      expect(screen.getByTestId("doctor-clinic-conflict")).toHaveTextContent(
        /second clinic login denied/i,
      );
    });

    channel.destroy();
  });

  it("renders DoctorPortalPage, performs audited Patient ID lookup, and displays cross-provider longitudinal summary", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/doctor/workspace")) {
        return new Response(
          JSON.stringify({
            doctor: DOCTOR_ME_RESPONSE.doctor_profile,
            active_session: DOCTOR_ME_RESPONSE.doctor_active_session,
            single_active_clinic_enforced: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/doctor/patients/lookup")) {
        return new Response(
          JSON.stringify({
            patient_id: "33333333-3333-4333-8333-333333333333",
            namma_arogya_id: "NA-7K4M-9P2X-Q",
            full_name: "Ananya Synthetic",
            contact_number: "+919876543210",
            permanent_address: "14 Synthetic Cross, Indiranagar, Bengaluru",
            preferred_locale: "en",
            status: "active",
            grant_id: "44444444-4444-4444-8444-444444444444",
            grant_source: "exact_patient_id_lookup",
            grant_expires_at: "2026-12-25T18:00:00Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/longitudinal-record")) {
        return new Response(
          JSON.stringify({
            patient: {
              patient_id: "33333333-3333-4333-8333-333333333333",
              namma_arogya_id: "NA-7K4M-9P2X-Q",
              full_name: "Ananya Synthetic",
              contact_number: "+919876543210",
              permanent_address: "14 Synthetic Cross, Indiranagar, Bengaluru",
              preferred_locale: "en",
              status: "active",
              grant_id: "44444444-4444-4444-8444-444444444444",
              grant_source: "exact_patient_id_lookup",
              grant_expires_at: "2026-12-25T18:00:00Z",
            },
            viewing_clinic_id: "11111111-1111-4111-8111-111111111111",
            viewing_doctor_user_id: "doc_1",
            cross_provider_read_only_for_other_clinics: true,
            summary: {
              generated_mode: "deterministic_structured_rollup",
              active_allergies: ["Penicillin"],
              ongoing_conditions: [],
              recent_surgeries: [],
              recent_surgeries_count: 0,
              active_prescriptions_count: 0,
              total_finalized_encounters: 0,
              last_encounter_at: null,
              recent_encounter_headlines: [],
            },
            history_entries: [],
            surgeries: [],
            encounters: [],
            prescriptions: [],
            reports: [],
            appointments: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const qc = createNammaArogyaQueryClient();
    const channel = createSecurityChannelController(qc);

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/c/indiranagar-general/doctor"]}>
          <Routes>
            <Route
              path="/c/:clinicSlug/*"
              element={<DoctorPortalPage securityChannel={channel} />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("doctor-active-clinic")).toHaveTextContent(
        "Indiranagar General Clinic",
      );
    });
    expect(screen.getByText("KMC-SYNTH-2026-001")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Namma Arogya Patient ID"), {
      target: { value: "NA-7K4M-9P2X-Q" },
    });
    fireEvent.click(screen.getByRole("button", { name: /look up patient/i }));

    await waitFor(() => {
      expect(screen.getByTestId("doctor-patient-chart")).toHaveTextContent("Ananya Synthetic");
      expect(screen.getByTestId("doctor-longitudinal-summary")).toHaveTextContent(
        "Read-Only Enforced",
      );
    });

    fireEvent.click(within(screen.getByTestId("portal-sidebar")).getByRole("button", { name: /history & surgeries/i }));
    await waitFor(() => expect(screen.queryByTestId("doctor-longitudinal-summary")).toBeNull());
    expect(screen.getByTestId("patient-id-qr")).toBeInTheDocument();

    channel.destroy();
  });
});
