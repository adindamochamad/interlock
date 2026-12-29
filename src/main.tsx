import { StrictMode, useCallback, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { ConvexReactClient, ConvexProviderWithAuth } from "convex/react";
import { AuthKitProvider, useAuth } from "@workos-inc/authkit-react";
import "./index.css";
import App from "./App.tsx";
import { startReporting } from "./lib/reporting";

const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
const workosClientId = import.meta.env.VITE_WORKOS_CLIENT_ID as string | undefined;
if (!convexUrl) {
  throw new Error("Missing VITE_CONVEX_URL. Run `npx convex dev` to provision a deployment.");
}
if (!workosClientId) {
  throw new Error("Missing VITE_WORKOS_CLIENT_ID. Set it in .env.local from the WorkOS dashboard.");
}

const convex = new ConvexReactClient(convexUrl);

// Ask the backend where error reports go, then (only if it says) load Sentry.
// Started before render so a crash during the first paint is still reported.
startReporting(convex);
// Defaults to the app's own origin + base path (works on localhost AND on a
// project GitHub Pages subpath). Register this exact URI in WorkOS → Redirects.
const redirectUri =
  (import.meta.env.VITE_WORKOS_REDIRECT_URI as string | undefined) ??
  window.location.origin + import.meta.env.BASE_URL;

// Bridge WorkOS AuthKit's auth state into the shape Convex expects. Convex
// then sends the WorkOS access token with every request and validates it.
function useAuthForConvex() {
  const { user, isLoading, getAccessToken } = useAuth();
  const fetchAccessToken = useCallback(
    async (_opts: { forceRefreshToken: boolean }) => {
      try {
        return (await getAccessToken()) ?? null;
      } catch {
        return null;
      }
    },
    [getAccessToken],
  );
  return useMemo(
    () => ({ isLoading, isAuthenticated: !!user, fetchAccessToken }),
    [isLoading, user, fetchAccessToken],
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AuthKitProvider clientId={workosClientId} redirectUri={redirectUri} devMode>
      <ConvexProviderWithAuth client={convex} useAuth={useAuthForConvex}>
        <App />
      </ConvexProviderWithAuth>
    </AuthKitProvider>
  </StrictMode>,
);
