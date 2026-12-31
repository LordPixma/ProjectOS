import { StrictMode, Suspense, lazy, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router";
import "@fontsource-variable/inter";
import "./index.css";
import { api } from "./lib/api";
import { AppProvider, useApp } from "./lib/app";
import { Toaster } from "./lib/toast";
import { ConfirmHost, PageLoader, PromptHost } from "./components/ui";
import { Layout } from "./components/Layout";
import { OfflineScreen } from "./components/Pwa";
import { startPwa } from "./lib/pwa";
import { AuthPage, InvitePage, ForgotPage, ResetPage } from "./pages/Auth";

const HomePage = lazy(() => import("./pages/Home"));
const BoardPage = lazy(() => import("./pages/BoardPage"));
const MyWorkPage = lazy(() => import("./pages/MyWork"));
const InboxPage = lazy(() => import("./pages/Inbox"));
const DocPage = lazy(() => import("./pages/DocPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const GoalsPage = lazy(() => import("./pages/GoalsPage"));
const WorkspaceSettings = lazy(() => import("./pages/WorkspaceSettings"));
const AccountPage = lazy(() => import("./pages/Account"));
const PublicFormPage = lazy(() => import("./pages/PublicForm"));
const PublicBoardPage = lazy(() => import("./pages/PublicBoard"));
const DevelopersPage = lazy(() => import("./pages/Developers"));
const TimesheetsPage = lazy(() => import("./pages/Timesheets"));
const TrashPage = lazy(() => import("./pages/Trash"));

/** The code for everyday pages, so they open offline even if they haven't been visited since an update. */
const warmUp = () => Promise.all([import("./pages/Home"), import("./pages/BoardPage"), import("./pages/MyWork"), import("./pages/Inbox"), import("./pages/DocPage"), import("./views/TableView"), import("./views/KanbanView"), import("./views/CalendarView"), import("./views/TimelineView")]).then(() => api.get("/my-work")).catch(() => undefined);

function Protected({ children }: { children: React.ReactNode }) {
  const { me, loading, unreachable } = useApp();
  const loc = useLocation();
  useEffect(() => {
    if (!me?.id || !import.meta.env.PROD) return;
    const t = setTimeout(warmUp, 5000);
    return () => clearTimeout(t);
  }, [me?.id]);
  if (loading) return <div className="h-full flex"><PageLoader /></div>;
  if (!me && unreachable) return <OfflineScreen />;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

function App() {
  return (
    <Suspense fallback={<div className="h-full flex"><PageLoader /></div>}>
      <Routes>
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/signup" element={<AuthPage mode="signup" />} />
        <Route path="/forgot" element={<ForgotPage />} />
        <Route path="/reset" element={<ResetPage />} />
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="/f/:token" element={<PublicFormPage />} />
        <Route path="/developers" element={<DevelopersPage />} />
        <Route path="/share/:token" element={<PublicBoardPage />} />
        <Route
          element={
            <Protected>
              <Layout />
            </Protected>
          }
        >
          <Route index element={<HomePage />} />
          <Route path="my-work" element={<MyWorkPage />} />
          <Route path="inbox" element={<InboxPage />} />
          <Route path="boards/:id" element={<BoardPage />} />
          <Route path="docs/:id" element={<DocPage />} />
          <Route path="dashboards/:id" element={<DashboardPage />} />
          <Route path="time" element={<TimesheetsPage />} />
          <Route path="goals" element={<GoalsPage />} />
          <Route path="workspace" element={<WorkspaceSettings />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="trash" element={<TrashPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

// A deploy replaces the hashed files, so a tab opened before it can ask for a chunk that's gone.
// Reload to pick up the new version; the timestamp stops a reload loop if the chunk really is broken.
window.addEventListener("vite:preloadError", (e) => {
  if (!navigator.onLine) return; // reloading would lose the open page; the page error screen offers a retry
  const last = Number(sessionStorage.getItem("dw:chunk-reload") ?? 0);
  if (Date.now() - last < 30_000) return;
  sessionStorage.setItem("dw:chunk-reload", String(Date.now()));
  e.preventDefault();
  window.location.reload();
});

startPwa();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider>
        <App />
        <Toaster />
        <ConfirmHost />
        <PromptHost />
      </AppProvider>
    </BrowserRouter>
  </StrictMode>,
);
