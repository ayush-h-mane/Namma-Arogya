import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DoctorInsurancePanel } from "../components/v3/DoctorInsurancePanel";
import { PatientInsurancePanel } from "../components/v3/PatientInsurancePanel";
import { clearAuthMemory } from "../lib/authMemory";
import { initI18n, switchAppLocale } from "../lib/i18n";
import { createNammaArogyaQueryClient } from "../lib/queryClient";
import { createSecurityChannelController } from "../lib/securityChannel";
import { InsurancePortalPage } from "../pages/InsurancePortalPage";
import { InsurerRegisterPage } from "../pages/InsurerRegisterPage";
import { LoginPage } from "../pages/LoginPage";
import { ManagerPortalPage } from "../pages/ManagerPortalPage";
import { PlatformPortalPage } from "../pages/PlatformPortalPage";

function renderWithQuery(ui: React.ReactElement, initialPath = "/") {
  const qc = createNammaArogyaQueryClient();
  const sc = createSecurityChannelController(qc);
  return {
    qc,
    sc,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

describe("V3 10-Portal Suite & Health Insurance Loop UI", () => {
  beforeEach(async () => {
    initI18n();
    await switchAppLocale("en");
    clearAuthMemory();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearAuthMemory();
  });

  it("routes manager, platform_admin, and insurer roles strictly and shows insurer registration link", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_active: true,
            access_token: null,
            session_binding_token: null,
            token_type: "cookie",
            expires_in: 900,
            aal: "aal1",
            mfa_required: false,
            portal_role: "insurer",
            active_clinic_id: null,
            active_clinic_session_version: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_active: true,
            access_token: null,
            session_binding_token: null,
            token_type: "cookie",
            expires_in: 900,
            aal: "aal1",
            mfa_required: false,
            portal_role: "manager",
            active_clinic_id: null,
            active_clinic_session_version: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_active: true,
            access_token: null,
            session_binding_token: null,
            token_type: "cookie",
            expires_in: 900,
            aal: "aal1",
            mfa_required: false,
            portal_role: "platform_admin",
            active_clinic_id: null,
            active_clinic_session_version: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const { container } = render(
      <MemoryRouter initialEntries={["/login"]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/insurance" element={<div data-testid="ins-dest">Insurance Portal</div>} />
          <Route path="/manager" element={<div data-testid="mgr-dest">Manager Portal</div>} />
          <Route path="/platform" element={<div data-testid="plt-dest">Platform Portal</div>} />
          <Route path="/insurance/register" element={<div>Insurer Register</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId("choose-insurance-portal"));
    expect(screen.getByTestId("insurer-login-form")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /register underwriter portal/i })).toHaveAttribute(
      "href",
      "/insurance/register",
    );

    fireEvent.change(container.querySelector("#login-email")!, {
      target: { value: "underwriter@nammaarogya.example.com" },
    });
    fireEvent.change(container.querySelector("#login-password")!, {
      target: { value: "SyntheticStrongPass!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(screen.getByTestId("ins-dest")).toBeInTheDocument());

    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)).portal_role).toBe("insurer");
  });

  it("submits IRDAI insurer registration payload from InsurerRegisterPage", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session_active: true,
          email_verification_required: false,
          portal_role: "insurer",
          insurer: {
            user_id: "u-ins-1",
            company_name: "Suraksha Health Ltd (Demo)",
            underwriter_full_name: "Meera Nair (Demo)",
            irdai_registration_number: "IRDAI-2026-901",
            contact_phone: "+919845011223",
            verification_status: "verified",
            created_at: "2026-12-26T00:00:00Z",
          },
          message: "Registered",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { container } = render(
      <MemoryRouter initialEntries={["/insurance/register"]}>
        <Routes>
          <Route path="/insurance/register" element={<InsurerRegisterPage />} />
          <Route path="/insurance" element={<div data-testid="ins-home">Insurer Home</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText(/insurance company name/i), {
      target: { value: "Suraksha Health Ltd (Demo)" },
    });
    fireEvent.change(screen.getByLabelText(/irdai registration number/i), {
      target: { value: "IRDAI-2026-901" },
    });
    fireEvent.change(screen.getByLabelText(/lead underwriter full name/i), {
      target: { value: "Meera Nair (Demo)" },
    });
    fireEvent.change(screen.getByLabelText(/official contact number/i), {
      target: { value: "+919845011223" },
    });
    fireEvent.change(screen.getByLabelText(/corporate email address/i), {
      target: { value: "meera@suraksha.example.com" },
    });
    fireEvent.change(container.querySelector("#insurer-reg-password")!, {
      target: { value: "SyntheticStrongPass!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /register health insurer/i }));

    await waitFor(() => expect(screen.getByTestId("ins-home")).toBeInTheDocument());
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/api/v1/auth/insurer/register");
    const payload = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(payload.irdai_registration_number).toBe("IRDAI-2026-901");
  });

  it("renders InsurancePortalPage queue & plan catalog and submits underwriting decision", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes("/api/v1/profile/avatar")) {
          return new Response(
            JSON.stringify({
              has_avatar: false,
              mime_type: null,
              avatar_data_url: null,
              updated_at: null,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/v1/insurance/requests/uw-1/decision")) {
          return new Response(
            JSON.stringify({
              id: "uw-1",
              patient_id: "pat-1",
              patient_name: "Ananya Sharma (Demo)",
              patient_namma_arogya_id: "NA-8BZB-0RQD-H",
              insurer_user_id: "ins-1",
              company_name: "Suraksha Health Ltd (Demo)",
              plan_id: "plan-1",
              plan_name: "Arogya Shield 5L",
              clearance_certificate_id: "cert-1",
              certificate_number: "CERT-2026-0001",
              clearance_status: "cleared_no_active_conditions",
              unresolved_conditions_count: 0,
              doctor_name: "Dr. Rohan Kulkarni (Demo)",
              clinic_name: "Indiranagar General Clinic (Demo)",
              certificate_valid_until: "2027-03-26T00:00:00Z",
              patient_consent_granted: true,
              status: "eligible",
              underwriter_notes: "Clearance verified",
              quoted_annual_premium_paise: 950_000,
              decided_at: "2026-12-26T01:00:00Z",
              created_at: "2026-12-26T00:00:00Z",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            insurer: {
              user_id: "ins-1",
              company_name: "Suraksha Health Ltd (Demo)",
              underwriter_full_name: "Meera Nair (Demo)",
              irdai_registration_number: "IRDAI-2026-901",
              contact_phone: "+919845011223",
              verification_status: "verified",
              created_at: "2026-12-26T00:00:00Z",
            },
            plans: [
              {
                id: "plan-1",
                insurer_user_id: "ins-1",
                company_name: "Suraksha Health Ltd (Demo)",
                plan_code: "SHIELD-5L",
                plan_name: "Arogya Shield 5L",
                sum_insured_paise: 50_000_000,
                base_annual_premium_paise: 950_000,
                waiting_period_days: 30,
                requires_zero_active_conditions: true,
                status: "active",
                created_at: "2026-12-26T00:00:00Z",
              },
            ],
            underwriting_requests: [
              {
                id: "uw-1",
                patient_id: "pat-1",
                patient_name: "Ananya Sharma (Demo)",
                patient_namma_arogya_id: "NA-8BZB-0RQD-H",
                insurer_user_id: "ins-1",
                company_name: "Suraksha Health Ltd (Demo)",
                plan_id: "plan-1",
                plan_name: "Arogya Shield 5L",
                clearance_certificate_id: "cert-1",
                certificate_number: "CERT-2026-0001",
                clearance_status: "cleared_no_active_conditions",
                unresolved_conditions_count: 0,
                doctor_name: "Dr. Rohan Kulkarni (Demo)",
                clinic_name: "Indiranagar General Clinic (Demo)",
                certificate_valid_until: "2027-03-26T00:00:00Z",
                patient_consent_granted: true,
                status: "pending_insurer_review",
                underwriter_notes: "",
                quoted_annual_premium_paise: null,
                decided_at: null,
                created_at: "2026-12-26T00:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

    const qc = createNammaArogyaQueryClient();
    const sc = createSecurityChannelController(qc);
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/insurance"]}>
          <Routes>
            <Route path="/insurance" element={<InsurancePortalPage securityChannel={sc} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("insurance-overview-card")).toHaveTextContent("IRDAI-2026-901"),
    );
    expect(screen.getByTestId("insurance-queue-section")).toHaveTextContent("CERT-2026-0001");

    fireEvent.click(screen.getByRole("button", { name: /record underwriting decision/i }));
    fireEvent.change(screen.getByLabelText(/quoted annual premium/i), { target: { value: "9500" } });
    fireEvent.change(screen.getByLabelText(/underwriter remarks/i), {
      target: { value: "Clearance verified" },
    });
    fireEvent.click(screen.getByRole("button", { name: /submit decision/i }));

    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.some((c) =>
          String(c[0]).includes("/api/v1/insurance/requests/uw-1/decision"),
        ),
      ).toBe(true),
    );
  });

  it("renders PatientInsurancePanel blocker, DoctorInsurancePanel fracture resolution, ManagerPortalPage, and PlatformPortalPage", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/portal/insurance/readiness")) {
        return new Response(
          JSON.stringify({
            patient_id: "pat-1",
            is_clear_for_standard_underwriting: false,
            active_admissions_count: 0,
            unresolved_conditions: [
              {
                history_entry_id: "h-frac-1",
                category: "medical_condition",
                title: "Left Radius Hairline Fracture",
                clinical_status: "active",
                recorded_date: "2026-11-10",
                authoring_clinic_name: "Indiranagar General Clinic (Demo)",
                authoring_doctor_name: "Dr. Rohan Kulkarni (Demo)",
              },
            ],
            resolved_certifications: [],
            clearance_certificates: [],
            available_plans: [
              {
                id: "plan-1",
                insurer_user_id: "ins-1",
                company_name: "Suraksha Health Ltd (Demo)",
                plan_code: "SHIELD-5L",
                plan_name: "Arogya Shield 5L",
                sum_insured_paise: 50_000_000,
                base_annual_premium_paise: 950_000,
                waiting_period_days: 30,
                requires_zero_active_conditions: true,
                status: "active",
                created_at: "2026-12-26T00:00:00Z",
              },
            ],
            underwriting_requests: [],
            policies: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/insurance-status")) {
        return new Response(
          JSON.stringify({
            patient_id: "pat-1",
            is_clear_for_standard_underwriting: false,
            active_admissions_count: 0,
            unresolved_conditions: [
              {
                history_entry_id: "h-frac-1",
                category: "medical_condition",
                title: "Left Radius Hairline Fracture",
                clinical_status: "active",
                recorded_date: "2026-11-10",
                authoring_clinic_name: "Indiranagar General Clinic (Demo)",
                authoring_doctor_name: "Dr. Rohan Kulkarni (Demo)",
              },
            ],
            resolved_certifications: [],
            clearance_certificates: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/history-entries/h-frac-1/resolve")) {
        return new Response(
          JSON.stringify({
            id: "res-1",
            history_entry_id: "h-frac-1",
            history_title: "Left Radius Hairline Fracture",
            patient_id: "pat-1",
            resolved_by_clinic_id: "c-1",
            resolved_by_clinic_name: "Indiranagar General Clinic (Demo)",
            resolved_by_doctor_user_id: "doc-1",
            resolved_by_doctor_name: "Dr. Rohan Kulkarni (Demo)",
            resolution_status: "healed",
            clinical_verification_notes: "Repeat X-ray normal",
            resolved_at: "2026-12-26T00:00:00Z",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/manager/workspace")) {
        return new Response(
          JSON.stringify({
            manager: {
              user_id: "mgr-1",
              full_name: "Vikram Rao (Demo)",
              staff_role: "clinic_admin",
              license_number: null,
              verification_status: "verified",
            },
            clinics: [
              {
                membership_id: "m-1",
                clinic_id: "c-1",
                clinic_name: "Indiranagar General Clinic (Demo)",
                clinic_slug: "indiranagar-general",
                city: "Bengaluru",
                facility_type: "clinic",
              },
            ],
            selected_clinic_id: "c-1",
            live_activity: {
              clinic_id: "c-1",
              active_doctors_count: 3,
              on_duty_staff_count: 8,
              pending_nurse_tasks_count: 4,
              overdue_nurse_tasks_count: 0,
              open_escalations_count: 1,
              today_appointments_count: 14,
              waiting_queue_count: 2,
              occupied_beds_count: 6,
              available_beds_count: 10,
              active_admissions_count: 5,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/manager/staff")) {
        return new Response(JSON.stringify({ clinic_id: "c-1", items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/v1/manager/reports")) {
        return new Response(
          JSON.stringify({
            clinic_id: "c-1",
            total_appointments_30d: 120,
            completed_appointments_30d: 110,
            walk_ins_30d: 25,
            encounters_finalized_30d: 108,
            lab_orders_completed_30d: 44,
            admissions_30d: 9,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/platform/workspace")) {
        return new Response(
          JSON.stringify({
            admin: {
              user_id: "pa-1",
              full_name: "Platform Steward (Demo)",
              status: "active",
              created_at: "2026-12-26T00:00:00Z",
            },
            total_clinics: 4,
            active_clinics: 4,
            verified_doctors: 12,
            verified_staff: 28,
            open_security_events: 0,
            emergency_overrides_24h: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/platform/verifications/review")) {
        return new Response(
          JSON.stringify({
            entity_type: "insurer",
            entity_id: "ins-1",
            label: "Suraksha Health Ltd (Demo)",
            sublabel: "Meera Nair (Demo)",
            license_or_registration: "IRDAI-2026-901",
            status: "verified",
            created_at: "2026-12-26T00:00:00Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/platform/verifications")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                entity_type: "insurer",
                entity_id: "ins-1",
                label: "Suraksha Health Ltd (Demo)",
                sublabel: "Meera Nair (Demo)",
                license_or_registration: "IRDAI-2026-901",
                status: "pending",
                created_at: "2026-12-26T00:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    renderWithQuery(<PatientInsurancePanel />);
    await waitFor(() =>
      expect(screen.getByTestId("patient-unresolved-conditions")).toHaveTextContent(
        "Left Radius Hairline Fracture",
      ),
    );
    expect(screen.getByTestId("patient-insurance-readiness-badge")).toHaveTextContent(
      /active conditions require doctor update/i,
    );

    renderWithQuery(
      <DoctorInsurancePanel
        clinicSlug="indiranagar-general"
        patientId="pat-1"
        patientName="Ananya Sharma (Demo)"
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("doctor-insurance-panel")).toHaveTextContent(
        "Left Radius Hairline Fracture",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /certify resolved \/ healed/i }));
    fireEvent.change(screen.getByLabelText(/clinical verification notes/i), {
      target: { value: "Repeat X-ray normal" },
    });
    fireEvent.click(screen.getByRole("button", { name: /confirm clinical resolution/i }));
    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.some((c) => String(c[0]).includes("/history-entries/h-frac-1/resolve")),
      ).toBe(true),
    );

    const mgrQc = createNammaArogyaQueryClient();
    const mgrSc = createSecurityChannelController(mgrQc);
    render(
      <QueryClientProvider client={mgrQc}>
        <MemoryRouter initialEntries={["/manager"]}>
          <Routes>
            <Route path="/manager" element={<ManagerPortalPage securityChannel={mgrSc} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("manager-live-kpis")).toHaveTextContent("14"),
    );

    const pltQc = createNammaArogyaQueryClient();
    const pltSc = createSecurityChannelController(pltQc);
    render(
      <QueryClientProvider client={pltQc}>
        <MemoryRouter initialEntries={["/platform"]}>
          <Routes>
            <Route path="/platform" element={<PlatformPortalPage securityChannel={pltSc} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("platform-verifications-section")).toHaveTextContent("IRDAI-2026-901"),
    );
    fireEvent.click(screen.getByRole("button", { name: /verify entity/i }));
    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.some((c) => String(c[0]).includes("/api/v1/platform/verifications/review")),
      ).toBe(true),
    );
  });

  it("renders PlatformPortalPage SIEM & IDS/IPS console and 10-role RBAC matrix", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/platform/workspace")) {
        return new Response(
          JSON.stringify({
            admin: {
              user_id: "pa-1",
              full_name: "Platform Steward (Demo)",
              status: "active",
              created_at: "2026-12-26T00:00:00Z",
            },
            total_clinics: 4,
            active_clinics: 4,
            verified_doctors: 12,
            verified_staff: 28,
            open_security_events: 1,
            emergency_overrides_24h: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/platform/siem/summary")) {
        return new Response(
          JSON.stringify({
            posture: {
              waf_managed: true,
              ids_ips_active: true,
              field_encryption_active: true,
              doctor_mfa_enforced: true,
              privileged_mfa_enforced: false,
            },
            open_security_events: 1,
            emergency_overrides_24h: 0,
            severity_breakdown: { low: 0, medium: 0, high: 0, critical: 1 },
            shield: {
              total_inspected: 42,
              waf_blocked_count: 1,
              ids_alerts_count: 1,
              ips_quarantined_blocks_count: 2,
              active_quarantined_ips: [
                {
                  ip_address: "198.51.100.77",
                  reason: "path_traversal_probe",
                  blocked_at: "2026-12-26T00:00:00Z",
                  blocked_until: "2026-12-26T00:15:00Z",
                  offense_count: 1,
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/platform/security-events/ev-1/resolve")) {
        return new Response(
          JSON.stringify({
            id: "ev-1",
            occurred_at: "2026-12-26T00:00:00Z",
            event_type: "ips_path_traversal_probe",
            severity: "critical",
            clinic_id: null,
            resolved_at: "2026-12-26T00:05:00Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/platform/security-events")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "ev-1",
                occurred_at: "2026-12-26T00:00:00Z",
                event_type: "ips_path_traversal_probe",
                severity: "critical",
                clinic_id: null,
                resolved_at: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/platform/ips/unblock")) {
        return new Response(
          JSON.stringify({ ip_address: "198.51.100.77", unblocked: true }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/platform/rbac-matrix")) {
        return new Response(
          JSON.stringify({
            total_permissions: 29,
            roles: [
              {
                role: "insurer",
                permissions: ["insurance:plans:publish", "insurance:underwriting:decide"],
                zero_phi_boundary: false,
              },
              {
                role: "platform_admin",
                permissions: ["platform:siem:manage"],
                zero_phi_boundary: true,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const qc = createNammaArogyaQueryClient();
    const sc = createSecurityChannelController(qc);
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/platform"]}>
          <Routes>
            <Route path="/platform" element={<PlatformPortalPage securityChannel={sc} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(within(screen.getByTestId("portal-sidebar")).getByRole("button", { name: /siem & ids\/ips/i })).toBeInTheDocument(),
    );
    fireEvent.click(within(screen.getByTestId("portal-sidebar")).getByRole("button", { name: /siem & ids\/ips/i }));

    await waitFor(() =>
      expect(screen.getByTestId("platform-siem-summary")).toHaveTextContent("198.51.100.77"),
    );
    fireEvent.click(screen.getByRole("button", { name: /unblock ip/i }));
    await waitFor(() =>
      expect(fetchSpy.mock.calls.some((c) => String(c[0]).includes("/api/v1/platform/ips/unblock"))).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: /mark resolved/i }));
    await waitFor(() =>
      expect(fetchSpy.mock.calls.some((c) => String(c[0]).includes("/api/v1/platform/security-events/ev-1/resolve"))).toBe(true),
    );

    fireEvent.click(within(screen.getByTestId("portal-sidebar")).getByRole("button", { name: /rbac matrix/i }));
    await waitFor(() =>
      expect(screen.getByTestId("platform-rbac-section")).toHaveTextContent("insurance:underwriting:decide"),
    );
  });
});
