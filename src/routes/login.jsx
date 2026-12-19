import { createFileRoute, Link, Navigate, useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { AlertCircle, CheckCircle2, LogIn, Server, Smartphone } from "lucide-react";
import { Header } from "@/components/Header";
import {
  getApiBaseUrl,
  getSession,
  isNativeApp,
  login,
  loginOfflineDevice,
  setCustomApiUrl,
  testServerHealth,
} from "@/lib/api";

export const Route = createFileRoute("/login")({
  head: () => ({
    meta: [
      { title: "Login — SepsiOmics" },
      { name: "description", content: "Sign in to access SepsiOmics clinical workflows." },
    ],
  }),
  component: LoginPage,
});

function getSafeRedirect(redirectParam) {
  if (
    typeof redirectParam === "string" &&
    redirectParam.startsWith("/") &&
    !redirectParam.startsWith("//") &&
    redirectParam !== "/login" &&
    redirectParam !== "/signup"
  ) {
    return redirectParam;
  }
  return "/upload";
}

function LoginPage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const native = isNativeApp();
  const existingSession = getSession();
  const targetRoute = getSafeRedirect(search?.redirect);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [showServerConfig, setShowServerConfig] = useState(native);
  const [serverUrl, setServerUrl] = useState(getApiBaseUrl());
  const [serverStatus, setServerStatus] = useState(null);
  const [offlineMode, setOfflineMode] = useState(false);

  if (existingSession?.access_token) {
    return <Navigate to={targetRoute} replace />;
  }

  const saveServer = () => {
    const updated = setCustomApiUrl(serverUrl);
    setServerUrl(updated);
    setServerStatus({ ok: true, text: `Saved: ${updated}` });
  };

  const checkServer = async () => {
    setServerStatus({ ok: true, text: "Testing connection..." });
    try {
      const updated = setCustomApiUrl(serverUrl);
      setServerUrl(updated);
      const health = await testServerHealth(updated);
      setServerStatus({
        ok: health.database === "ok",
        text:
          health.database === "ok"
            ? "Connected to server & Supabase database."
            : `Server reachable, database status: ${health.database}`,
      });
    } catch (err) {
      setServerStatus({
        ok: false,
        text: err instanceof Error ? err.message : "Could not connect to server.",
      });
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (native && offlineMode) {
        await loginOfflineDevice(email, password);
      } else {
        await login(email, password);
      }
      navigate({ to: targetRoute, replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen">
      <Header />
      <div className="mx-auto max-w-md px-4 py-12 sm:px-6 sm:py-16">
        <h1 className="font-display text-3xl font-bold tracking-tight">Clinical Login</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Sign in with your SepsiOmics account to upload cohorts, save predictions, and monitor patients.
        </p>

        <form
          onSubmit={submit}
          className="mt-8 rounded-2xl border border-border bg-card p-6 shadow-[var(--shadow-card)]"
        >
          <label className="block text-sm font-medium">
            Email
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="doctor@hospital.org"
              className="mt-2 flex h-10 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring"
              required
              disabled={loading}
            />
          </label>
          <label className="mt-4 block text-sm font-medium">
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="mt-2 flex h-10 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring"
              required
              disabled={loading}
            />
          </label>

          {native && (
            <label className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={offlineMode}
                onChange={(e) => setOfflineMode(e.target.checked)}
                className="rounded border-input"
              />
              <Smartphone className="h-3.5 w-3.5 text-primary" />
              <span>Use Offline Device Account (when no server is running)</span>
            </label>
          )}

          {error && (
            <div className="mt-4 space-y-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <p className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </p>
              {native && !offlineMode && error.includes("Unable to reach") && (
                <button
                  type="button"
                  onClick={() => {
                    setOfflineMode(true);
                    setError(null);
                  }}
                  className="underline font-semibold"
                >
                  Switch to Offline Device Mode
                </button>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <LogIn className="h-4 w-4" /> {loading ? "Signing in..." : "Sign in"}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-muted-foreground">
          Don&apos;t have an account?{" "}
          <Link to="/signup" className="font-medium text-primary hover:underline">
            Create an account
          </Link>
        </p>

        <div className="mt-6 rounded-2xl border border-border bg-card/70 p-4">
          <button
            type="button"
            onClick={() => setShowServerConfig((v) => !v)}
            className="flex w-full items-center justify-between text-xs font-semibold text-muted-foreground hover:text-foreground"
          >
            <span className="inline-flex items-center gap-1.5">
              <Server className="h-3.5 w-3.5 text-primary" /> Server Connection Settings
            </span>
            <span>{showServerConfig ? "Hide" : "Configure"}</span>
          </button>
          {showServerConfig && (
            <div className="mt-3 space-y-2">
              <input
                type="url"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="http://192.168.1.10:5000/api/v1"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-ring"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-muted-foreground">
                  Set your PC LAN IP or deployed API URL for mobile.
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={checkServer}
                    className="shrink-0 rounded-lg border border-border bg-background px-3 py-1 text-xs font-medium hover:bg-muted"
                  >
                    Test
                  </button>
                  <button
                    type="button"
                    onClick={saveServer}
                    className="shrink-0 rounded-lg bg-primary/10 px-3 py-1 text-xs font-semibold text-primary hover:bg-primary/20"
                  >
                    Save URL
                  </button>
                </div>
              </div>
              {serverStatus && (
                <p
                  className={`inline-flex items-center gap-1 text-[11px] ${serverStatus.ok ? "text-emerald-600" : "text-destructive"}`}
                >
                  {serverStatus.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{serverStatus.text}</span>
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
