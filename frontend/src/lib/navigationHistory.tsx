import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from "react-router-dom";

interface NavigationHistoryContextValue {
  readonly depth: number;
}

const NavigationHistoryContext = createContext<NavigationHistoryContextValue | null>(null);

/**
 * Tracks intra-app PUSH/POP navigation depth so BackButton can safely step back
 * (`navigate(-1)`) when prior history exists or fall back when opened directly.
 */
export function NavigationHistoryProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const [depth, setDepth] = useState(0);

  useEffect(() => {
    if (navigationType === "PUSH") {
      setDepth((prev) => prev + 1);
    } else if (navigationType === "POP") {
      setDepth((prev) => Math.max(0, prev - 1));
    }
  }, [location.key, navigationType]);

  return (
    <NavigationHistoryContext.Provider value={{ depth }}>
      {children}
    </NavigationHistoryContext.Provider>
  );
}

/**
 * Returns `canGoBack` and a safe `goBack()` handler that navigates `-1` when
 * previous history exists in the app, otherwise routes to `fallbackTo`.
 */
export function useSafeBack(fallbackTo = "/login"): {
  readonly canGoBack: boolean;
  readonly goBack: () => void;
} {
  const navigate = useNavigate();
  const location = useLocation();
  const context = useContext(NavigationHistoryContext);

  const browserIdx =
    typeof window !== "undefined" && typeof window.history.state?.idx === "number"
      ? window.history.state.idx
      : 0;

  const canGoBack =
    context !== null
      ? context.depth > 0 || browserIdx > 0
      : browserIdx > 0 || location.key !== "default";

  const goBack = useCallback(() => {
    if (canGoBack) {
      navigate(-1);
      return;
    }
    navigate(fallbackTo);
  }, [canGoBack, fallbackTo, navigate]);

  return { canGoBack, goBack };
}

/**
 * Synchronizes a static portal tab enum (`?tab=...`) with React Router search params
 * (PUSH history on change, zero PHI in URL) so Back/Forward returns to previous tabs.
 */
export function useUrlTabState<T extends string>(
  defaultTab: T,
  validTabs: readonly T[],
  paramName = "tab",
): [T, (nextTab: T) => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get(paramName);
  const activeTab: T = raw && validTabs.includes(raw as T) ? (raw as T) : defaultTab;

  const setTab = useCallback(
    (nextTab: T) => {
      if (nextTab === activeTab) return;
      const next = new URLSearchParams(searchParams);
      if (nextTab === defaultTab) {
        next.delete(paramName);
      } else {
        next.set(paramName, nextTab);
      }
      setSearchParams(next);
    },
    [activeTab, defaultTab, paramName, searchParams, setSearchParams],
  );

  return [activeTab, setTab];
}
