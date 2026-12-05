import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider, createBrowserRouter } from "react-router-dom";
import "./index.css";
import Landing from "./pages/Landing";
import { PrefsProvider } from "./lib/prefs";
import { ErrorBoundary } from "./components/ErrorBoundary";

const Room = lazy(() => import("./pages/Room"));
const Club = lazy(() => import("./pages/Club"));

const routeFallback = (
  <div className="flex min-h-[100dvh] items-center justify-center bg-[#131312] text-sm text-white/60">
    Loading…
  </div>
);

const router = createBrowserRouter([
  { path: "/", element: <Landing /> },
  {
    path: "/room/:roomId",
    element: (
      <Suspense fallback={routeFallback}>
        <Room />
      </Suspense>
    ),
  },
  {
    path: "/club/:clubId",
    element: (
      <Suspense fallback={routeFallback}>
        <Club />
      </Suspense>
    ),
  },
]);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <PrefsProvider>
        <RouterProvider router={router} />
      </PrefsProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
