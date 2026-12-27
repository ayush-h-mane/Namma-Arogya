import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InfoBanner } from "../components/InfoBanner";
import { PatientIdQrCard } from "../components/PatientIdQrCard";
import { PortalHeader } from "../components/PortalHeader";
import { PortalShell } from "../components/PortalShell";
import { ToastBanner } from "../components/ToastBanner";
import { initI18n, switchAppLocale } from "../lib/i18n";
import { ThemeProvider } from "../lib/theme";

describe("Topbar Sign-Out Removal, Edit Profile Modal, Image Upload, Close (x) Buttons & Glassmorphism", () => {
  beforeEach(async () => {
    initI18n();
    await switchAppLocale("en");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("removes Sign out and Sign out all devices from both PortalHeader and PortalShell top bars while preserving them in sidebar footer", () => {
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/doctor"]}>
          <PortalHeader
            badgeLabel="Doctor Portal"
            subtitle="Dr. Synthetic"
            onSignOut={vi.fn()}
            onSignOutAll={vi.fn()}
          />
          <PortalShell
            badgeLabel="Owner Portal"
            subtitle="Vikram Owner"
            navLabel="Owner Sections"
            activeId="overview"
            onSelect={vi.fn()}
            items={[{ id: "overview", label: "Overview" }]}
            onSignOut={vi.fn()}
            onSignOutAll={vi.fn()}
          >
            <div>Main Body</div>
          </PortalShell>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const legacyHeader = document.querySelector(".cs-topbar") as HTMLElement;
    expect(legacyHeader).toBeTruthy();
    expect(within(legacyHeader).queryByRole("button", { name: /sign out/i })).toBeNull();

    const shellTopbar = screen.getByTestId("portal-topbar");
    expect(within(shellTopbar).queryByRole("button", { name: /sign out/i })).toBeNull();
    expect(within(shellTopbar).getByTestId("theme-toggle")).toBeInTheDocument();

    const sidebar = screen.getByTestId("portal-sidebar");
    expect(within(sidebar).getByRole("button", { name: /^sign out$/i })).toBeInTheDocument();
    expect(within(sidebar).getByRole("button", { name: /sign out all devices/i })).toBeInTheDocument();
  });

  it("opens ProfileEditModal with x close button and reveals Save updated profile only when edits or photo changes are made", async () => {
    let finishSave!: () => void;
    const pendingSave = new Promise<void>((resolve) => { finishSave = resolve; });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v1/profile/avatar") && (!init?.method || init.method === "GET")) {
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
      if (url.endsWith("/api/v1/profile/me") && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            user_id: "u-1",
            email: "dr.synthetic@nammaarogya.example.com",
            full_name: "Dr. Synthetic",
            contact_phone: "+919876543210",
            avatar_data_url: null,
            avatar_mime_type: null,
            avatar_updated_at: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/profile/me") && init?.method === "PATCH") {
        await pendingSave;
        return new Response(
          JSON.stringify({
            user_id: "u-1",
            email: "dr.synthetic@nammaarogya.example.com",
            full_name: "Dr. Synthetic Updated",
            contact_phone: "+919876543210",
            avatar_data_url: null,
            avatar_mime_type: null,
            avatar_updated_at: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/owner"]}>
          <PortalShell
            badgeLabel="Owner Portal"
            subtitle="Dr. Synthetic"
            navLabel="Owner Sections"
            activeId="overview"
            onSelect={vi.fn()}
            items={[{ id: "overview", label: "Overview" }]}
            onSignOut={vi.fn()}
          >
            <div>Owner Content</div>
          </PortalShell>
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByTestId("shell-edit-profile-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("profile-edit-modal")).toBeInTheDocument();
      expect(screen.getByTestId("modal-profile-fullname")).toHaveValue("Dr. Synthetic");
    });

    // Save button must NOT be rendered before any edit
    expect(screen.queryByTestId("modal-save-profile-btn")).toBeNull();
    expect(screen.getByTestId("modal-avatar-input")).toBeInTheDocument();

    // Edit display name -> Save updated profile appears
    fireEvent.change(screen.getByTestId("modal-profile-fullname"), {
      target: { value: "Dr. Synthetic Updated" },
    });
    const saveBtn = screen.getByTestId("modal-save-profile-btn");
    expect(saveBtn).toHaveTextContent(/save updated profile/i);
    fireEvent.click(saveBtn);
    expect(screen.getByTestId("modal-profile-fullname")).toBeDisabled();
    expect(screen.getByTestId("modal-profile-phone")).toBeDisabled();
    expect(screen.getByTestId("portal-sidebar")).toHaveTextContent("Dr. Synthetic Updated");
    finishSave();

    await waitFor(() => {
      expect(screen.getByText(/profile updated and audited successfully/i)).toBeInTheDocument();
    });
    expect(screen.getByTestId("modal-profile-fullname")).toBeEnabled();

    expect(
      fetchMock.mock.calls.some(
        (c) => String(c[0]).includes("/api/v1/profile/me") && c[1]?.method === "PATCH",
      ),
    ).toBe(true);

    // Top-right x close button dismisses modal
    fireEvent.click(screen.getByTestId("modal-close-btn"));
    expect(screen.queryByTestId("profile-edit-modal")).toBeNull();
  });

  it("provides working x close buttons on PatientIdQrCard popup, ToastBanner, and InfoBanner plus glassmorphism CSS", () => {
    render(
      <>
        <PatientIdQrCard
          patientId="NA-7K4M-9P2X-Q"
          fullName="Ananya Synthetic"
          copied={false}
          onCopy={vi.fn()}
        />
        <ToastBanner tone="info" message="Saved cleanly" />
        <InfoBanner tone="subtle" message="Read-only clinical summary notice" />
      </>,
    );

    fireEvent.click(screen.getByTestId("patient-id-qr"));
    expect(screen.getByTestId("patient-qr-modal")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("qr-modal-close"));
    expect(screen.queryByTestId("patient-qr-modal")).toBeNull();

    expect(screen.getByText("Saved cleanly")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("toast-close-btn"));
    expect(screen.queryByText("Saved cleanly")).toBeNull();

    expect(screen.getByText("Read-only clinical summary notice")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("info-banner-close"));
    expect(screen.queryByText("Read-only clinical summary notice")).toBeNull();

    const here = path.dirname(fileURLToPath(import.meta.url));
    const css = fs.readFileSync(path.resolve(here, "../styles.css"), "utf8");
    expect(css).toContain("--na-glass-bg");
    expect(css).toContain("backdrop-filter:");
    expect(css).toContain(".cs-modal-close");
  });
});

