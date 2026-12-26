import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PortalWorkspace } from "../components/PortalSidebar";
import { SelectionBar } from "../components/SelectionBar";
import { ThemeToggle } from "../components/ThemeToggle";
import { initI18n, switchAppLocale } from "../lib/i18n";
import { ThemeProvider } from "../lib/theme";
import { LoginPage } from "../pages/LoginPage";

describe("Green/Orange/White Palette, Night Mode Toggle, Sidebars & Selection Bars", () => {
  beforeEach(async () => {
    initI18n();
    await switchAppLocale("en");
    document.cookie = "na_theme=; Path=/; Max-Age=0";
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.cookie = "na_theme=; Path=/; Max-Age=0";
    delete document.documentElement.dataset.theme;
  });

  it("toggles Night Mode cleanly via ThemeProvider without touching browser storage", () => {
    const setItemSpy = vi.fn();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        setItem: setItemSpy,
        getItem: vi.fn(),
        removeItem: vi.fn(),
        clear: vi.fn(),
        length: 0,
        key: vi.fn(),
      },
    });
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      value: {
        setItem: setItemSpy,
        getItem: vi.fn(),
        removeItem: vi.fn(),
        clear: vi.fn(),
        length: 0,
        key: vi.fn(),
      },
    });

    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );

    const toggle = screen.getByTestId("theme-toggle");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(document.documentElement.dataset.theme).toBe("light");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.cookie).toContain("na_theme=dark");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("renders collapsible PortalWorkspace sidebar with selection state and collapse toggle", () => {
    const onSelect = vi.fn();
    render(
      <PortalWorkspace
        navLabel="Workspace Navigation"
        sidebarTitle="Clinical Desk"
        activeId="overview"
        onSelect={onSelect}
        items={[
          { id: "overview", label: "Overview", badge: 3 },
          { id: "billing", label: "Billing", accent: "orange", badge: 7 },
        ]}
      >
        <div>Panel Body</div>
      </PortalWorkspace>,
    );

    const sidebar = screen.getByTestId("portal-sidebar");
    const collapseBtn = screen.getByTestId("sidebar-collapse-toggle");
    expect(collapseBtn).toHaveAttribute("aria-expanded", "true");
    expect(sidebar.className).not.toContain("cs-sidebar-collapsed");

    fireEvent.click(collapseBtn);
    expect(collapseBtn).toHaveAttribute("aria-expanded", "false");
    expect(sidebar.className).toContain("cs-sidebar-collapsed");

    fireEvent.click(screen.getByRole("button", { name: /billing/i }));
    expect(onSelect).toHaveBeenCalledWith("billing");
  });

  it("filters role chooser groups via SelectionBar and renders ThemeToggle on LoginPage", () => {
    const onChange = vi.fn();
    render(
      <SelectionBar
        ariaLabel="Sample Selection"
        variant="orange"
        value="a"
        onChange={onChange}
        options={[
          { id: "a", label: "Alpha", badge: 2 },
          { id: "b", label: "Beta", badge: 4 },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /beta/i }));
    expect(onChange).toHaveBeenCalledWith("b");

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/login"]}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(screen.getByTestId("theme-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("login-portal-filter")).toBeInTheDocument();
    expect(screen.getByTestId("choose-patient-portal")).toBeInTheDocument();
    expect(screen.getByTestId("choose-lab-portal")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /patients & doctors/i }));
    expect(screen.getByTestId("choose-patient-portal")).toBeInTheDocument();
    expect(screen.queryByTestId("choose-lab-portal")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /all portals/i }));
    expect(screen.getByTestId("choose-lab-portal")).toBeInTheDocument();
  });

  it("uses Green, Orange & White tokens with zero purple hexes and includes Night Mode rules in styles.css", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const css = fs.readFileSync(path.resolve(here, "../styles.css"), "utf8");

    expect(css).toContain("--na-accent: #15803d;");
    expect(css).toContain("--na-orange: #ea580c;");
    expect(css).toContain("--na-surface: #ffffff;");
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain(".cs-sidebar");
    expect(css).toContain(".cs-selection-bar");

    for (const legacyPurpleHex of [
      "#5b4656",
      "#483644",
      "#6b434b",
      "#533239",
      "#6d28d9",
      "#7c3aed",
      "#9333ea",
    ]) {
      expect(css.toLowerCase()).not.toContain(legacyPurpleHex);
    }
  });
});
