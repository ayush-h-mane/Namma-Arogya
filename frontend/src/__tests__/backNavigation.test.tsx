import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";

import { BackButton } from "../components/BackButton";
import { PortalHeader } from "../components/PortalHeader";
import { clearAuthMemory } from "../lib/authMemory";
import { initI18n } from "../lib/i18n";
import { NavigationHistoryProvider, useUrlTabState } from "../lib/navigationHistory";
import { LoginPage } from "../pages/LoginPage";
import { OwnerRegisterPage } from "../pages/OwnerRegisterPage";

function BrowserHistoryDriver() {
  const navigate = useNavigate();
  return (
    <button type="button" data-testid="simulate-browser-back" onClick={() => navigate(-1)}>
      Browser Back
    </button>
  );
}

const TEST_TABS = ["roster", "onboard_doctor", "billing"] as const;

function TabbedPortalHarness() {
  const [activeTab, setActiveTab] = useUrlTabState("roster", TEST_TABS);
  return (
    <div>
      <PortalHeader badgeLabel="Facility Owner Portal" onSignOut={() => undefined} />
      <div>
        <button type="button" onClick={() => setActiveTab("roster")}>
          Roster
        </button>
        <button type="button" onClick={() => setActiveTab("onboard_doctor")}>
          Onboard Doctor
        </button>
        <button type="button" onClick={() => setActiveTab("billing")}>
          Billing
        </button>
      </div>
      <div data-testid="active-tab-label">{activeTab}</div>
    </div>
  );
}

describe("Back navigation & URL history support", () => {
  beforeEach(() => {
    initI18n();
    clearAuthMemory();
  });

  it("pushes LoginPage role selection & forgot-password mode so browser Back steps cleanly back", () => {
    render(
      <MemoryRouter initialEntries={["/login"]}>
        <NavigationHistoryProvider>
          <BrowserHistoryDriver />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
          </Routes>
        </NavigationHistoryProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("portal-role-chooser")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("choose-owner-portal"));
    expect(screen.getByTestId("owner-login-form")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /forgot password/i }));
    expect(screen.getByRole("button", { name: /send reset link/i })).toBeInTheDocument();

    // Browser Back from Forgot Password -> Owner Sign In
    fireEvent.click(screen.getByTestId("simulate-browser-back"));
    expect(screen.getByTestId("owner-login-form")).toBeInTheDocument();

    // Browser Back from Owner Sign In -> Role Chooser
    fireEvent.click(screen.getByTestId("simulate-browser-back"));
    expect(screen.getByTestId("portal-role-chooser")).toBeInTheDocument();
  });

  it("returns from OwnerRegisterPage to the previous Owner Sign-In screen when clicking BackButton", () => {
    render(
      <MemoryRouter initialEntries={["/login"]}>
        <NavigationHistoryProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/owner/register" element={<OwnerRegisterPage />} />
          </Routes>
        </NavigationHistoryProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId("choose-owner-portal"));
    expect(screen.getByTestId("owner-login-form")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: /register your clinic or hospital/i }));
    expect(screen.getByTestId("owner-register-form")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("nav-back-btn"));
    expect(screen.getByTestId("owner-login-form")).toBeInTheDocument();
  });

  it("steps back to the previous portal tab via PortalHeader BackButton when using useUrlTabState", () => {
    render(
      <MemoryRouter initialEntries={["/owner"]}>
        <NavigationHistoryProvider>
          <Routes>
            <Route path="/owner" element={<TabbedPortalHarness />} />
          </Routes>
        </NavigationHistoryProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("active-tab-label")).toHaveTextContent("roster");

    fireEvent.click(screen.getByRole("button", { name: "Onboard Doctor" }));
    expect(screen.getByTestId("active-tab-label")).toHaveTextContent("onboard_doctor");

    fireEvent.click(screen.getByRole("button", { name: "Billing" }));
    expect(screen.getByTestId("active-tab-label")).toHaveTextContent("billing");

    // First Back -> Onboard Doctor
    fireEvent.click(screen.getByTestId("nav-back-btn"));
    expect(screen.getByTestId("active-tab-label")).toHaveTextContent("onboard_doctor");

    // Second Back -> Roster
    fireEvent.click(screen.getByTestId("nav-back-btn"));
    expect(screen.getByTestId("active-tab-label")).toHaveTextContent("roster");
  });

  it("falls back safely to fallbackTo when BackButton is clicked with no prior history entry", () => {
    render(
      <MemoryRouter initialEntries={["/direct-entry"]}>
        <NavigationHistoryProvider>
          <Routes>
            <Route path="/direct-entry" element={<BackButton fallbackTo="/login" />} />
            <Route path="/login" element={<div data-testid="fallback-login">Sign In</div>} />
          </Routes>
        </NavigationHistoryProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId("nav-back-btn"));
    expect(screen.getByTestId("fallback-login")).toBeInTheDocument();
  });
});
