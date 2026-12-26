import { QueryClientProvider } from "@tanstack/react-query";
import { Suspense, lazy, useEffect, useMemo } from "react";
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";

import { PortalSkeleton } from "./components/PortalSkeleton";
import { SecurityGate } from "./components/SecurityGate";
import { registerApiSecurityHook } from "./lib/apiClient";
import { createNammaArogyaQueryClient } from "./lib/queryClient";
import { queryKeys } from "./lib/queryKeys";
import { createReconnectManager } from "./lib/reconnectManager";
import { createSecurityChannelController } from "./lib/securityChannel";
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
const ReceptionPortalPage = lazy(() =>
  import("./pages/ReceptionPortalPage").then((m) => ({ default: m.ReceptionPortalPage })),
);
const LabPortalPage = lazy(() =>
  import("./pages/LabPortalPage").then((m) => ({ default: m.LabPortalPage })),
);
const MfaChallengePage = lazy(() =>
  import("./pages/MfaChallengePage").then((m) => ({ default: m.MfaChallengePage })),
);
const ResetPasswordPage = lazy(() =>
  import("./pages/ResetPasswordPage").then((m) => ({ default: m.ResetPasswordPage })),
);
const WorkspaceShellPage = lazy(() =>
  import("./pages/WorkspaceShellPage").then((m) => ({ default: m.WorkspaceShellPage })),
);

function RouteLoadingFallback() {
  return <PortalSkeleton label="Loading Namma Arogya..." />;
}

function AppRoutes() {
  const navigate = useNavigate();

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
      <SecurityGate
        controller={securityChannel}
        onReturnToSignIn={() => navigate("/login", { replace: true })}
      >
        <Suspense fallback={<RouteLoadingFallback />}>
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
            <Route
              path="/pharmacy/*"
              element={<PharmacyPortalPage securityChannel={securityChannel} />}
            />
            <Route
              path="/reception/*"
              element={<ReceptionPortalPage securityChannel={securityChannel} />}
            />
            <Route
              path="/lab/*"
              element={<LabPortalPage securityChannel={securityChannel} />}
            />
            <Route
              path="/platform/*"
              element={<WorkspaceShellPage contour="platform" securityChannel={securityChannel} />}
            />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        </Suspense>
      </SecurityGate>
    </QueryClientProvider>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
