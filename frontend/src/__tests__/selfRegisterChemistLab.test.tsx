import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pharmacyApi, labApi } from "../lib/apiClient";
import { clearAuthMemory } from "../lib/authMemory";
import { initI18n, switchAppLocale } from "../lib/i18n";
import { ThemeProvider } from "../lib/theme";
import { LabRegisterPage } from "../pages/LabRegisterPage";
import { LoginPage } from "../pages/LoginPage";
import { PharmacyRegisterPage } from "../pages/PharmacyRegisterPage";

describe("Standalone Chemist & External Lab Technician Self-Registration", () => {
  beforeEach(async () => {
    initI18n();
    await switchAppLocale("en");
    clearAuthMemory();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows registration links on Pharmacist and Lab Technician login screens", () => {
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/login?portal=pharmacist"]}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(
      screen.getByRole("link", { name: /register pharmacy store/i }),
    ).toHaveAttribute("href", "/pharmacy/register");

    cleanup();

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/login?portal=lab_technician"]}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(
      screen.getByRole("link", { name: /register lab technician portal/i }),
    ).toHaveAttribute("href", "/lab/register");
  });

  it("submits PharmacyRegisterPage with store name, store address, drug license, and uppercase GSTIN", async () => {
    const spy = vi.spyOn(pharmacyApi, "register").mockResolvedValue({
      session_active: true,
      email_verification_required: false,
      portal_role: "pharmacist",
      pharmacist: {
        user_id: "pharm-1",
        full_name: "Kiran Chemist",
        staff_role: "pharmacist",
        license_number: "KA-BLR-DL-2026-102",
        verification_status: "verified",
        gstin_number: "29ABCDE1234F1Z5",
      },
      store: {
        membership_id: "mem-1",
        clinic_id: "store-1",
        clinic_name: "Namma Janatha Medicals",
        clinic_slug: "namma-janatha-medicals",
        city: "Bengaluru",
        address_line: "42 12th Main Indiranagar Bengaluru 560038",
        license_number: "KA-BLR-DL-2026-102",
        gstin_number: "29ABCDE1234F1Z5",
        is_external_facility: true,
      },
      message: "Registered",
    });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/pharmacy/register"]}>
          <Routes>
            <Route path="/pharmacy/register" element={<PharmacyRegisterPage />} />
            <Route path="/pharmacy" element={<div data-testid="pharmacy-landed">Pharmacy OK</div>} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.change(container.querySelector("#pharmacy-reg-name")!, {
      target: { value: "Kiran Chemist" },
    });
    fireEvent.change(container.querySelector("#pharmacy-reg-phone")!, {
      target: { value: "+919845011223" },
    });
    fireEvent.change(container.querySelector("#pharmacy-reg-email")!, {
      target: { value: "chemist@example.org" },
    });
    fireEvent.change(container.querySelector("#pharmacy-reg-password")!, {
      target: { value: "ChemistPass#2026" },
    });
    fireEvent.change(container.querySelector("#pharmacy-reg-store")!, {
      target: { value: "Namma Janatha Medicals" },
    });
    fireEvent.change(container.querySelector("#pharmacy-reg-license")!, {
      target: { value: "KA-BLR-DL-2026-102" },
    });
    fireEvent.change(container.querySelector("#pharmacy-reg-gstin")!, {
      target: { value: "29abcde1234f1z5" },
    });
    fireEvent.change(container.querySelector("#pharmacy-reg-address")!, {
      target: { value: "42 12th Main Indiranagar Bengaluru 560038" },
    });

    fireEvent.submit(screen.getByTestId("pharmacy-register-form"));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({
        full_name: "Kiran Chemist",
        email: "chemist@example.org",
        contact_phone: "+919845011223",
        password: "ChemistPass#2026",
        store_name: "Namma Janatha Medicals",
        store_address: "42 12th Main Indiranagar Bengaluru 560038",
        license_number: "KA-BLR-DL-2026-102",
        gstin_number: "29ABCDE1234F1Z5",
        city: "Bengaluru",
        state: "Karnataka",
      });
      expect(screen.getByTestId("pharmacy-landed")).toBeInTheDocument();
    });
  });

  it("submits LabRegisterPage with license number and external lab address requirement", async () => {
    const spy = vi.spyOn(labApi, "register").mockResolvedValue({
      session_active: true,
      email_verification_required: false,
      portal_role: "lab_technician",
      technician: {
        user_id: "lab-1",
        full_name: "Meera Lab Tech",
        staff_role: "lab_technician",
        license_number: "NABL-MC-2026-4410",
        verification_status: "verified",
        is_external: true,
      },
      lab: {
        membership_id: "mem-2",
        clinic_id: "lab-fac-1",
        clinic_name: "Namma Precision Diagnostics",
        clinic_slug: "namma-precision-diagnostics",
        city: "Bengaluru",
        address_line: "88 MG Road 2nd Floor Bengaluru 560001",
        license_number: "NABL-MC-2026-4410",
        is_external_facility: true,
      },
      message: "Registered",
    });

    const { container } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/lab/register"]}>
          <Routes>
            <Route path="/lab/register" element={<LabRegisterPage />} />
            <Route path="/lab" element={<div data-testid="lab-landed">Lab OK</div>} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const addressInput = container.querySelector<HTMLInputElement>("#lab-reg-address")!;
    const externalCheckbox = container.querySelector<HTMLInputElement>("#lab-reg-external")!;
    expect(externalCheckbox.checked).toBe(true);
    expect(addressInput).toHaveAttribute("required");

    // Toggling off external lab makes lab address optional
    fireEvent.click(externalCheckbox);
    expect(externalCheckbox.checked).toBe(false);
    expect(addressInput).not.toHaveAttribute("required");
    fireEvent.click(externalCheckbox);
    expect(addressInput).toHaveAttribute("required");

    fireEvent.change(container.querySelector("#lab-reg-name")!, {
      target: { value: "Meera Lab Tech" },
    });
    fireEvent.change(container.querySelector("#lab-reg-phone")!, {
      target: { value: "+919845099887" },
    });
    fireEvent.change(container.querySelector("#lab-reg-email")!, {
      target: { value: "labtech@example.org" },
    });
    fireEvent.change(container.querySelector("#lab-reg-password")!, {
      target: { value: "LabTechPass#2026" },
    });
    fireEvent.change(container.querySelector("#lab-reg-center")!, {
      target: { value: "Namma Precision Diagnostics" },
    });
    fireEvent.change(container.querySelector("#lab-reg-license")!, {
      target: { value: "NABL-MC-2026-4410" },
    });
    fireEvent.change(addressInput, {
      target: { value: "88 MG Road 2nd Floor Bengaluru 560001" },
    });

    fireEvent.submit(screen.getByTestId("lab-register-form"));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({
        full_name: "Meera Lab Tech",
        email: "labtech@example.org",
        contact_phone: "+919845099887",
        password: "LabTechPass#2026",
        lab_name: "Namma Precision Diagnostics",
        license_number: "NABL-MC-2026-4410",
        is_external_lab: true,
        lab_address: "88 MG Road 2nd Floor Bengaluru 560001",
        city: "Bengaluru",
        state: "Karnataka",
      });
      expect(screen.getByTestId("lab-landed")).toBeInTheDocument();
    });
  });
});
