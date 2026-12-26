import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type ThemePreference = "light" | "system" | "dark";
export type ResolvedTheme = "light" | "dark";
export type ThemeMode = ResolvedTheme;

const THEME_COOKIE_NAME = "na_theme";
const ONE_YEAR_SECONDS = 31536000;

function readInitialPreference(): ThemePreference {
  if (typeof document !== "undefined") {
    const cookieMatch = document.cookie.match(
      /(?:^|;\s*)na_theme=(light|system|dark)(?:;|$)/,
    );
    if (
      cookieMatch?.[1] === "light" ||
      cookieMatch?.[1] === "system" ||
      cookieMatch?.[1] === "dark"
    ) {
      return cookieMatch[1];
    }
  }
  return "light";
}

function readSystemTheme(): ResolvedTheme {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)")?.matches
  ) {
    return "dark";
  }
  return "light";
}

function writeThemeCookie(preference: ThemePreference): void {
  if (typeof document === "undefined") return;
  const secure =
    typeof window !== "undefined" && window.location.protocol === "https:"
      ? "; Secure"
      : "";
  document.cookie = `${THEME_COOKIE_NAME}=${preference}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax${secure}`;
}

function applyThemeToDom(resolvedTheme: ResolvedTheme, preference: ThemePreference): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = resolvedTheme;
  document.documentElement.dataset.themePreference = preference;
  document.documentElement.style.colorScheme = resolvedTheme;
  const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.content = resolvedTheme === "dark" ? "#0a140f" : "#ffffff";
  }
}

interface ThemeContextValue {
  readonly preference: ThemePreference;
  readonly theme: ResolvedTheme;
  readonly isDark: boolean;
  readonly setPreference: (preference: ThemePreference) => void;
  readonly setTheme: (preference: ThemePreference) => void;
  readonly toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  preference: "light",
  theme: "light",
  isDark: false,
  setPreference: () => undefined,
  setTheme: () => undefined,
  toggleTheme: () => undefined,
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() =>
    readInitialPreference(),
  );
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => readSystemTheme());

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    if (!mq) {
      return;
    }
    const syncFromMedia = (ev?: { matches?: boolean }) => {
      const nextMatches =
        typeof ev?.matches === "boolean" ? ev.matches : Boolean(mq.matches);
      setSystemTheme(nextMatches ? "dark" : "light");
    };
    syncFromMedia();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", syncFromMedia);
      return () => mq.removeEventListener("change", syncFromMedia);
    }
    if (typeof mq.addListener === "function") {
      mq.addListener(syncFromMedia);
      return () => mq.removeListener(syncFromMedia);
    }
    return undefined;
  }, []);

  const resolvedTheme: ResolvedTheme =
    preference === "system" ? systemTheme : preference;

  useEffect(() => {
    applyThemeToDom(resolvedTheme, preference);
    writeThemeCookie(preference);
  }, [resolvedTheme, preference]);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setPreferenceState((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const value = useMemo(
    () => ({
      preference,
      theme: resolvedTheme,
      isDark: resolvedTheme === "dark",
      setPreference,
      setTheme: setPreference,
      toggleTheme,
    }),
    [preference, resolvedTheme, setPreference, toggleTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
