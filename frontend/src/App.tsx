import { SiteCredit } from "./components/SiteCredit";
import { QueryClientProvider } from "@tanstack/react-query";
import { Suspense, lazy, useEffect, useMemo } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { PortalSkeleton } from "./components/PortalSkeleton";
import { ConnectionStatus } from "./components/ConnectionStatus";
import { SecurityGate } from "./components/SecurityGate";
import { registerApiSecurityHook } from "./lib/apiClient";
import { createNammaArogyaQueryClient } from "./lib/queryClient";
import { queryKeys } from "./lib/queryKeys";
import { createReconnectManager } from "./lib/reconnectManager";
import { NavigationHistoryProvider } from "./lib/navigationHistory";
import { createSecurityChannelController } from "./lib/securityChannel";
import { ThemeProvider } from "./lib/theme";
import { LoginPage } from "./pages/LoginPage";

// Route-based code splitting (Track B): keeps initial role-chooser/login bundle lean & mobile-fast
const PatientRegisterPage = lazy(() =>
  import("./pages/PatientRegisterPage").then((m) => ({ default: m.PatientRegisterPage })),
);
const PatientPortalPage = lazy(() =>
  import("./pages/PatientPortalPage").then((m) => ({ default: m.PatientPortalPage })),
);
const DoctorClinicSelectPage = lazy(() =>
  import("./pages/DoctorClinicSelectPage").then((m) => ({ default: m.DoctorClinicSelectPage })),
);
const DoctorPortalPage = lazy(() =>
  import("./pages/DoctorPortalPage").then((m) => ({ default: m.DoctorPortalPage })),
);
const OwnerRegisterPage = lazy(() =>
  import("./pages/OwnerRegisterPage").then((m) => ({ default: m.OwnerRegisterPage })),
);
const OwnerPortalPage = lazy(() =>
  import("./pages/OwnerPortalPage").then((m) => ({ default: m.OwnerPortalPage })),
);
const NursePortalPage = lazy(() =>
  import("./pages/NursePortalPage").then((m) => ({ default: m.NursePortalPage })),
);
const PharmacyPortalPage = lazy(() =>
  import("./pages/PharmacyPortalPage").then((m) => ({ default: m.PharmacyPortalPage })),
);
const PharmacyRegisterPage = lazy(() =>
  import("./pages/PharmacyRegisterPage").then((m) => ({ default: m.PharmacyRegisterPage })),
);
const ReceptionPortalPage = lazy(() =>
  import("./pages/ReceptionPortalPage").then((m) => ({ default: m.ReceptionPortalPage })),
);
const LabPortalPage = lazy(() =>
  import("./pages/LabPortalPage").then((m) => ({ default: m.LabPortalPage })),
);
const LabRegisterPage = lazy(() =>
  import("./pages/LabRegisterPage").then((m) => ({ default: m.LabRegisterPage })),
);
const MfaChallengePage = lazy(() =>
  import("./pages/MfaChallengePage").then((m) => ({ default: m.MfaChallengePage })),
);
const ResetPasswordPage = lazy(() =>
  import("./pages/ResetPasswordPage").then((m) => ({ default: m.ResetPasswordPage })),
);
const ManagerPortalPage = lazy(() =>
  import("./pages/ManagerPortalPage").then((m) => ({ default: m.ManagerPortalPage })),
);
const PlatformPortalPage = lazy(() =>
  import("./pages/PlatformPortalPage").then((m) => ({ default: m.PlatformPortalPage })),
);
const InsurerRegisterPage = lazy(() =>
  import("./pages/InsurerRegisterPage").then((m) => ({ default: m.InsurerRegisterPage })),
);
const InsurancePortalPage = lazy(() =>
  import("./pages/InsurancePortalPage").then((m) => ({ default: m.InsurancePortalPage })),
);

function RouteLoadingFallback() {
  return <PortalSkeleton label="Loading Namma Arogya..." />;
}

function AppRoutes() {
  const navigate = useNavigate();
  const location = useLocation();

  const queryClient = useMemo(() => createNammaArogyaQueryClient(), []);
  const securityChannel = useMemo(
    () => createSecurityChannelController(queryClient),
    [queryClient],
  );

  useEffect(() => {
    registerApiSecurityHook((event) => {
      securityChannel.broadcast(event);
      void securityChannel.applyLocalEvent(event);
    });

    const reconnect = createReconnectManager({
      queryClient,
      getActiveTasks: () => [
        { queryKey: queryKeys.auth.me(), priority: 1 },
        { queryKey: queryKeys.health.ready(), priority: 2 },
        ...queryClient.getQueryCache().findAll({ type: "active", stale: true })
          .filter(({ state, queryKey }) =>
            state.status === "error" && state.data === undefined &&
            !["auth", "health"].includes(String(queryKey[0])) &&
            state.error instanceof TypeError,
          )
          .map(({ queryKey }) => ({ queryKey, priority: 2 as const })),
      ],
    });
    const detachReconnect = reconnect.attach();

    return () => {
      detachReconnect();
      securityChannel.destroy();
    };
  }, [queryClient, securityChannel]);

  return (
    <QueryClientProvider client={queryClient}>
      <ConnectionStatus />
      <SecurityGate
        controller={securityChannel}
        onReturnToSignIn={() => navigate("/login", { replace: true })}
      >
        <NavigationHistoryProvider>
          <Suspense fallback={<RouteLoadingFallback />}>
            <div key={location.pathname} className="cs-page-transition">
              <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<PatientRegisterPage />} />
            <Route path="/auth/mfa" element={<MfaChallengePage />} />
            <Route path="/auth/reset-callback" element={<ResetPasswordPage />} />
            {/* Doctor Portal V1 clinic-shift selection & active-clinic workspace (DOC-01) */}
            <Route
              path="/doctor/select-clinic"
              element={<DoctorClinicSelectPage securityChannel={securityChannel} />}
            />
            <Route
              path="/c/:clinicSlug/*"
              element={<DoctorPortalPage securityChannel={securityChannel} />}
            />
            <Route
              path="/portal/*"
              element={<PatientPortalPage securityChannel={securityChannel} />}
            />
            <Route path="/owner/register" element={<OwnerRegisterPage />} />
            <Route
              path="/owner/*"
              element={<OwnerPortalPage securityChannel={securityChannel} />}
            />
            <Route
              path="/nurse/*"
              element={<NursePortalPage securityChannel={securityChannel} />}
            />
            <Route path="/pharmacy/register" element={<PharmacyRegisterPage />} />
            <Route
              path="/pharmacy/*"
              element={<PharmacyPortalPage securityChannel={securityChannel} />}
            />
            <Route
              path="/reception/*"
              element={<ReceptionPortalPage securityChannel={securityChannel} />}
            />
            <Route path="/lab/register" element={<LabRegisterPage />} />
            <Route
              path="/lab/*"
              element={<LabPortalPage securityChannel={securityChannel} />}
            />
            <Route
              path="/manager/*"
              element={<ManagerPortalPage securityChannel={securityChannel} />}
            />
            <Route
              path="/platform/*"
              element={<PlatformPortalPage securityChannel={securityChannel} />}
            />
            <Route path="/insurance/register" element={<InsurerRegisterPage />} />
            <Route
              path="/insurance/*"
              element={<InsurancePortalPage securityChannel={securityChannel} />}
            />
            <Route path="*" element={<Navigate to="/login" replace />} />
              </Routes>
              {["/login", "/register", "/owner/register", "/pharmacy/register", "/lab/register",
                "/insurance/register", "/auth/reset-callback"].includes(location.pathname) && <SiteCredit />}
            </div>
          </Suspense>
        </NavigationHistoryProvider>
      </SecurityGate>
    </QueryClientProvider>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </ThemeProvider>
  );
}
