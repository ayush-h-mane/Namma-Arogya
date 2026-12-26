import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearAuthMemory } from "../lib/authMemory";
import { initI18n } from "../lib/i18n";
import { LoginPage } from "../pages/LoginPage";

describe("Role-first entry & strict Patient vs Doctor portal isolation", () => {
  beforeEach(() => {
    initI18n();
    clearAuthMemory();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearAuthMemory();
  });

  it("shows the 2-option role chooser first and loads isolated Patient vs Doctor sign-in forms", () => {
    render(
      <MemoryRouter initialEntries={["/login"]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<div>Patient Register</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("portal-role-chooser")).toBeInTheDocument();
    expect(screen.getByTestId("choose-patient-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-doctor-portal")).toBeInTheDocument();

    // Choosing Patient loads Patient sign-in + Patient registration link
    fireEvent.click(screen.getByTestId("choose-patient-portal"));
    expect(screen.getByTestId("patient-login-form")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /register for a namma arogya patient id/i })).toBeInTheDocument();

    // Switching back and choosing Doctor loads Doctor sign-in with NO patient registration link
    fireEvent.click(screen.getByRole("button", { name: /change role/i }));
    expect(screen.getByTestId("portal-role-chooser")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("choose-doctor-portal"));
    expect(screen.getByTestId("doctor-login-form")).toBeInTheDocument();
    expect(screen.getByTestId("doctor-verification-note")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /register/i })).toBeNull();
  });

  it("sends portal_role='patient' and routes strictly to /portal/profile on Patient sign-in", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session_active: true,
          access_token: null,
          session_binding_token: null,
          token_type: "cookie",
          expires_in: 900,
          aal: "aal1",
          mfa_required: false,
          portal_role: "patient",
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
          <Route path="/portal/profile" element={<div data-testid="patient-portal-dest">Patient Portal</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId("choose-patient-portal"));
    fireEvent.change(container.querySelector("input[type='email']")!, {
      target: { value: "ananya@nammaarogya.example.com" },
    });
    fireEvent.change(container.querySelector("input[type='password']")!, {
      target: { value: "SyntheticStrongPass!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("patient-portal-dest")).toBeInTheDocument();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(body).toEqual({
      email: "ananya@nammaarogya.example.com",
      password: "SyntheticStrongPass!2026",
      portal_role: "patient",
    });
  });

  it("blocks patient credentials on Doctor sign-in when server returns 403 PORTAL_ROLE_MISMATCH", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "PORTAL_ROLE_MISMATCH",
          title: "Doctor portal access denied",
          status: 403,
          detail:
            "This account is not a verified Namma Arogya doctor. Please select Patient to sign in to the Patient Portal.",
        }),
        { status: 403, headers: { "Content-Type": "application/problem+json" } },
      ),
    );

    const { container } = render(
      <MemoryRouter initialEntries={["/login?portal=doctor"]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/portal/profile" element={<div>Patient Portal</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("doctor-login-form")).toBeInTheDocument();
    fireEvent.change(container.querySelector("input[type='email']")!, {
      target: { value: "ananya@nammaarogya.example.com" },
    });
    fireEvent.change(container.querySelector("input[type='password']")!, {
      target: { value: "SyntheticStrongPass!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/not a verified namma arogya doctor/i);
    });

    const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(body.portal_role).toBe("doctor");
  });
});
