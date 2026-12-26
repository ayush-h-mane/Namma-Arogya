import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EmptyState } from "../components/EmptyState";
import { LanguageToggle } from "../components/LanguageToggle";
import { PatientIdQrCard } from "../components/PatientIdQrCard";
import { PortalSkeleton } from "../components/PortalSkeleton";
import { ToastBanner } from "../components/ToastBanner";
import { VitalsCards } from "../components/VitalsCards";
import { clearAuthMemory } from "../lib/authMemory";
import { initI18n, switchAppLocale } from "../lib/i18n";
import { LoginPage } from "../pages/LoginPage";
import { MfaChallengePage } from "../pages/MfaChallengePage";

describe("Namma Arogya Premium UI/UX, Clinical Motion & Accessibility", () => {
  beforeEach(async () => {
    initI18n();
    await switchAppLocale("en");
    clearAuthMemory();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders all 10 role portal cards with balanced grouping, trust strip, and 1-click Kannada LanguageToggle", async () => {
    render(
      <MemoryRouter initialEntries={["/login"]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("choose-patient-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-doctor-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-owner-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-nurse-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-pharmacy-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-reception-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-lab-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-manager-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-insurance-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-platform-portal")).toBeInTheDocument();
    expect(screen.getByLabelText("Privacy guarantees")).toBeInTheDocument();

    // Select Lab Portal and toggle language via 1-click segmented button
    fireEvent.click(screen.getByTestId("choose-lab-portal"));
    expect(screen.getByTestId("selected-portal-badge")).toHaveTextContent(
      "Lab / Diagnostic Portal",
    );

    const toggle = screen.getByTestId("language-toggle");
    expect(toggle).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "ಕನ್ನಡ" }));

    await waitFor(() => {
      expect(screen.getByTestId("selected-portal-badge")).toHaveTextContent(
        "ಲ್ಯಾಬ್ / ರೋಗನಿರ್ಣಯ ಪೋರ್ಟಲ್",
      );
    });

    fireEvent.click(screen.getByRole("button", { name: /ಪಾಸ್‌ವರ್ಡ್ ಮರೆತಿರಾ/i }));
    expect(screen.getByTestId("selected-portal-badge")).toHaveTextContent(
      "ಲ್ಯಾಬ್ / ರೋಗನಿರ್ಣಯ ಪೋರ್ಟಲ್",
    );
  });

  it("provides explicit id/name attributes and an accessible password visibility toggle on login", () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/login?portal=pharmacist"]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const emailInput = container.querySelector<HTMLInputElement>("#login-email");
    const passwordInput = container.querySelector<HTMLInputElement>("#login-password");
    expect(emailInput).toHaveAttribute("name", "email");
    expect(passwordInput).toHaveAttribute("name", "password");
    expect(passwordInput).toHaveAttribute("type", "password");

    const toggle = screen.getByTestId("password-visibility-toggle");
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(toggle);
    expect(passwordInput).toHaveAttribute("type", "text");
    expect(toggle).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(toggle);
    expect(passwordInput).toHaveAttribute("type", "password");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
  });

  it("opens and dismisses the enlarged Patient ID QR modal via click and Escape key", () => {
    const onCopy = vi.fn();
    render(
      <PatientIdQrCard
        patientId="NA-7K4M-9P2X-Q"
        fullName="Ananya Synthetic"
        copied={true}
        onCopy={onCopy}
      />,
    );

    expect(screen.queryByTestId("patient-qr-modal")).toBeNull();
    fireEvent.click(screen.getByTestId("patient-id-qr"));
    expect(screen.getByTestId("patient-qr-modal")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("patient-qr-modal")).toBeNull();

    fireEvent.click(screen.getByTestId("patient-id-qr"));
    fireEvent.click(screen.getByRole("button", { name: /close qr card/i }));
    expect(screen.queryByTestId("patient-qr-modal")).toBeNull();
  });

  it("renders PortalSkeleton, LanguageToggle, VitalsCards, EmptyState, and dismissable ToastBanner cleanly", async () => {
    const onDismiss = vi.fn();
    render(
      <>
        <PortalSkeleton label="Loading Pharmacy Portal..." themeClass="cs-pharmacy-theme" />
        <LanguageToggle />
        <VitalsCards
          observations={[
            {
              id: "v-1",
              clinic_id: "c-1",
              clinic_name: "Indiranagar General Clinic (Demo)",
              patient_id: "p-1",
              patient_name: "Ananya Sharma (Demo)",
              patient_namma_arogya_id: "NA-8BZB-0RQD-H",
              recorded_by_nurse_user_id: "n-1",
              recorded_by_nurse_name: "Kavya Deshmukh (Demo)",
              task_id: null,
              bp_systolic: 118,
              bp_diastolic: 76,
              pulse_bpm: 74,
              temperature_c: 36.7,
              spo2_percent: 99,
              weight_kg: 58.5,
              observation_note: "Resting comfortably.",
              recorded_at: "2026-12-26T03:00:00Z",
            },
          ]}
        />
        <EmptyState title="No items" description="Nothing recorded yet." />
        <ToastBanner tone="info" message="Saved cleanly" onDismiss={onDismiss} />
      </>,
    );

    expect(screen.getByRole("status", { name: "Loading Pharmacy Portal..." })).toHaveClass(
      "cs-pharmacy-theme",
    );
    expect(screen.getByTestId("vital-observation-card")).toHaveTextContent("118/76");
    expect(screen.getByTestId("vital-observation-card")).toHaveTextContent("99");
    expect(screen.getByTestId("empty-state")).toHaveTextContent("No items");

    fireEvent.click(screen.getByRole("button", { name: /dismiss message/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("renders Doctor MFA enrollment setup key with accessible code input and BrandMark", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            aal: "aal1",
            mfa_required: true,
            enrollment_required: true,
            factors: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            factor_id: "f-1",
            friendly_name: "Namma Arogya Authenticator",
            secret_base32: "JBSWY3DPEHPK3PXP",
            otpauth_uri:
              "otpauth://totp/Namma%20Arogya:doc%40nammaarogya.example.com?secret=JBSWY3DPEHPK3PXP&issuer=Namma%20Arogya",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      );

    const { container } = render(
      <MemoryRouter initialEntries={["/auth/mfa"]}>
        <Routes>
          <Route path="/auth/mfa" element={<MfaChallengePage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("mfa-enroll-secret")).toHaveTextContent("JBSWY3DPEHPK3PXP");
      expect(container.querySelector("#mfa-code")).toHaveAttribute("name", "code");
    });
  });
});
