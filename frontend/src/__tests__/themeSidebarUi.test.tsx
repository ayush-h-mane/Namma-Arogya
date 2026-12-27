import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PortalShell } from "../components/PortalShell";
import { PortalWorkspace } from "../components/PortalSidebar";
import { SelectionBar } from "../components/SelectionBar";
import { ThemeToggle } from "../components/ThemeToggle";
import { initI18n, switchAppLocale } from "../lib/i18n";
import { ThemeProvider } from "../lib/theme";
import { LoginPage } from "../pages/LoginPage";

describe("Green/Orange/White Palette, Night Mode Toggle, Sidebars & Selection Bars", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(async () => {
    initI18n();
    await switchAppLocale("en");
    document.cookie = "na_theme=; Path=/; Max-Age=0";
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    document.cookie = "na_theme=; Path=/; Max-Age=0";
    delete document.documentElement.dataset.theme;
  });

  it("defaults to Day mode, supports optional Night and live System mode without touching browser storage", () => {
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

    // Simulate OS dark mode active — Day mode must STILL be default when no cookie is set
    let osMatchesDark = true;
    const listeners = new Set<(ev: MediaQueryListEvent) => void>();
    const mockMatchMedia = vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return query === "(prefers-color-scheme: dark)" ? osMatchesDark : false;
      },
      media: query,
      onchange: null,
      addEventListener: (_event: string, cb: (ev: MediaQueryListEvent) => void) => {
        listeners.add(cb);
      },
      removeEventListener: (_event: string, cb: (ev: MediaQueryListEvent) => void) => {
        listeners.delete(cb);
      },
      addListener: (cb: (ev: MediaQueryListEvent) => void) => listeners.add(cb),
      removeListener: (cb: (ev: MediaQueryListEvent) => void) => listeners.delete(cb),
      dispatchEvent: vi.fn(),
    }));
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: mockMatchMedia,
    });

    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );

    const dayBtn = screen.getByTestId("theme-mode-light");
    const systemBtn = screen.getByTestId("theme-mode-system");
    const nightBtn = screen.getByTestId("theme-mode-dark");

    // 1. Default is Day Mode regardless of OS dark preference
    expect(dayBtn).toHaveAttribute("aria-pressed", "true");
    expect(systemBtn).toHaveAttribute("aria-pressed", "false");
    expect(nightBtn).toHaveAttribute("aria-pressed", "false");
    expect(document.documentElement.dataset.theme).toBe("light");

    // 2. Explicit Night Mode
    fireEvent.click(nightBtn);
    expect(nightBtn).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.cookie).toContain("na_theme=dark");

    // 3. System Mode reads OS preference (dark) and reacts live to OS changes
    fireEvent.click(systemBtn);
    expect(systemBtn).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.cookie).toContain("na_theme=system");

    osMatchesDark = false;
    act(() => {
      listeners.forEach((cb) => cb({ matches: false } as MediaQueryListEvent));
    });
    expect(document.documentElement.dataset.theme).toBe("light");

    osMatchesDark = true;
    act(() => {
      listeners.forEach((cb) => cb({ matches: true } as MediaQueryListEvent));
    });
    expect(document.documentElement.dataset.theme).toBe("dark");

    // 4. Switch back to Day Mode
    fireEvent.click(dayBtn);
    expect(dayBtn).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.cookie).toContain("na_theme=light");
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

  it("renders full-height PortalShell with collapsible sidebar, topbar title, and Day/System/Night switcher", () => {
    const onSelect = vi.fn();
    const onSignOut = vi.fn();
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/portal/profile"]}>
          <PortalShell
            badgeLabel="Patient Portal"
            subtitle="Ananya Synthetic · NA-1001"
            navLabel="Patient Portal Sections"
            sidebarTitle="Health Record"
            activeId="profile"
            onSelect={onSelect}
            items={[
              { id: "profile", label: "Profile" },
              { id: "prescriptions", label: "Prescriptions", badge: 2, accent: "orange" },
            ]}
            onSignOut={onSignOut}
          >
            <div>Shell Content Area</div>
          </PortalShell>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(screen.getByTestId("portal-sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("theme-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("sidebar-mobile-toggle")).toBeInTheDocument();
    expect(screen.getByText("Shell Content Area")).toBeInTheDocument();

    const shellCollapse = screen.getByTestId("sidebar-collapse-toggle");
    expect(shellCollapse).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(shellCollapse);
    expect(shellCollapse).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(within(screen.getByTestId("portal-sidebar")).getByRole("button", { name: /prescriptions/i }));
    expect(onSelect).toHaveBeenCalledWith("prescriptions");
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

  it("supports PortalShell mobile drawer open/close and enforces mobile layout ratio protections", () => {
    const onSelect = vi.fn();
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/portal/profile"]}>
          <PortalShell
            badgeLabel="Patient Portal"
            subtitle="Ananya Synthetic · NA-1001"
            navLabel="Patient Portal Sections"
            sidebarTitle="Health Record"
            activeId="profile"
            onSelect={onSelect}
            items={[
              { id: "profile", label: "Profile" },
              { id: "prescriptions", label: "Prescriptions" },
            ]}
            onSignOut={vi.fn()}
          >
            <div>Mobile Ratio Content</div>
          </PortalShell>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const sidebar = screen.getByTestId("portal-sidebar");
    const openBtn = screen.getByTestId("sidebar-mobile-toggle");
    const closeBtn = screen.getByTestId("sidebar-mobile-close");

    expect(sidebar.className).not.toContain("cs-app-sidebar-open");
    fireEvent.click(openBtn);
    expect(sidebar.className).toContain("cs-app-sidebar-open");
    fireEvent.click(closeBtn);
    expect(sidebar.className).not.toContain("cs-app-sidebar-open");

    const here = path.dirname(fileURLToPath(import.meta.url));
    const css = fs.readFileSync(path.resolve(here, "../styles.css"), "utf8");
    const indexHtml = fs.readFileSync(path.resolve(here, "../../index.html"), "utf8");

    expect(indexHtml).toContain("viewport-fit=cover");
    expect(css).toContain("100dvh");
    expect(css).toContain("overflow-x: clip");
    expect(css).toContain(".cs-app-sidebar .cs-app-sidebar-nav");
    expect(css).toContain("font-size: 16px");
    expect(css).toContain("env(safe-area-inset-bottom");
    expect(css).toContain(".cs-auth-form-card");
    expect(css).toContain("order: -1");
  });
});
