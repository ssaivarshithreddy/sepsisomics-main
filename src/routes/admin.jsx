import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  UserX,
} from "lucide-react";
import { Header } from "@/components/Header";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import {
  deleteAdminUser,
  getAdminOverview,
  getAdminUsers,
  getSession,
  updateAdminUser,
} from "@/lib/api";

export const Route = createFileRoute("/admin")({
  head: () => ({
    meta: [
      { title: "Admin Dashboard — SepsiOmics" },
      { name: "description", content: "Manage registered users, roles, and account status." },
    ],
  }),
  component: AdminPage,
});

function AdminPage() {
  const session = getSession();
  const currentUser = session?.user;
  const isAdmin = currentUser?.role === "admin";

  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [stats, userList] = await Promise.all([getAdminOverview(), getAdminUsers()]);
      setOverview(stats);
      setUsers(Array.isArray(userList) ? userList : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load admin data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isAdmin) {
      void loadData();
    } else {
      setLoading(false);
    }
  }, [isAdmin, loadData]);

  const filteredUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        String(u.email || "")
          .toLowerCase()
          .includes(q) ||
        String(u.full_name || "")
          .toLowerCase()
          .includes(q),
    );
  }, [users, query]);

  const handleRoleToggle = async (user) => {
    const nextRole = user.role === "admin" ? "doctor" : "admin";
    setBusyId(user.id);
    setError(null);
    try {
      const updated = await updateAdminUser(user.id, { role: nextRole });
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, ...updated } : u)));
      void loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update role.");
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusToggle = async (user) => {
    const nextActive = user.is_active === false;
    setBusyId(user.id);
    setError(null);
    try {
      const updated = await updateAdminUser(user.id, { is_active: nextActive });
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, ...updated } : u)));
      void loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update status.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (user) => {
    if (!window.confirm(`Permanently delete account ${user.email}?`)) return;
    setBusyId(user.id);
    setError(null);
    try {
      await deleteAdminUser(user.id);
      setUsers((prev) => prev.filter((u) => u.id !== user.id));
      void loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete user.");
    } finally {
      setBusyId(null);
    }
  };

  if (!isAdmin) {
    return (
      <ProtectedRoute>
        <div className="min-h-screen">
          <Header />
          <div className="mx-auto max-w-lg px-4 py-20 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
              <Shield className="h-7 w-7" />
            </span>
            <h1 className="mt-5 font-display text-3xl font-bold">Admin Access Required</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Your account ({currentUser?.email || "signed-in user"}) has role{" "}
              <strong>{currentUser?.role || "doctor"}</strong>. Sign in with an administrator account
              to manage users.
            </p>
            <Link
              to="/upload"
              className="mt-6 inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
            >
              Back to Upload
            </Link>
          </div>
        </div>
      </ProtectedRoute>
    );
  }

  return (
    <ProtectedRoute>
      <div className="min-h-screen">
        <Header />

        <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
                <ShieldCheck className="h-3.5 w-3.5" />
                Administrator Panel
              </span>
              <h1 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                User Management
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                View, promote, disable, or remove accounts registered in SepsiOmics.
              </p>
            </div>
            <button
              type="button"
              onClick={loadData}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium hover:bg-muted disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>

          {error && (
            <div className="mb-6 flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* KPI Overview */}
          <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <Users className="h-4 w-4 text-primary" /> Total Users
              </div>
              <div className="mt-2 font-display text-3xl font-bold">
                {overview?.total_users ?? users.length}
              </div>
            </div>
            <div className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <UserCheck className="h-4 w-4 text-emerald-600" /> Active Users
              </div>
              <div className="mt-2 font-display text-3xl font-bold">
                {overview?.active_users ?? users.filter((u) => u.is_active !== false).length}
              </div>
            </div>
            <div className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <Shield className="h-4 w-4 text-primary" /> Administrators
              </div>
              <div className="mt-2 font-display text-3xl font-bold">
                {overview?.admin_users ?? users.filter((u) => u.role === "admin").length}
              </div>
            </div>
            <div className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <Activity className="h-4 w-4 text-accent" /> Saved Predictions
              </div>
              <div className="mt-2 font-display text-3xl font-bold">
                {overview?.total_predictions ?? 0}
              </div>
            </div>
          </div>

          {/* Search & Table */}
          <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
              <h2 className="font-display text-lg font-semibold">
                Registered Accounts ({filteredUsers.length})
              </h2>
              <div className="relative w-full sm:w-72">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by email or name..."
                  className="flex h-9 w-full rounded-lg border border-input bg-background pl-9 pr-3 text-sm outline-none focus:ring-1 focus:ring-ring"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="border-b border-border bg-muted/50 text-xs uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 font-semibold">User</th>
                    <th className="px-4 py-3 font-semibold">Role</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold">Predictions</th>
                    <th className="px-4 py-3 font-semibold">Joined</th>
                    <th className="px-4 py-3 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {loading && users.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                        Loading registered users...
                      </td>
                    </tr>
                  ) : filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                        No users found.
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((user) => {
                      const isSelf = user.id === currentUser?.id;
                      const isActive = user.is_active !== false;
                      const busy = busyId === user.id;

                      return (
                        <tr key={user.id} className="hover:bg-muted/30">
                          <td className="px-4 py-3">
                            <div className="font-medium text-foreground">
                              {user.full_name || "—"}
                              {isSelf && (
                                <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                  You
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground">{user.email}</div>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ${
                                user.role === "admin"
                                  ? "bg-primary/15 text-primary"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {user.role}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                                isActive
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                                  : "bg-destructive/15 text-destructive"
                              }`}
                            >
                              {isActive ? "Active" : "Disabled"}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs">
                            {user.predictions_count ?? 0}
                          </td>
                          <td className="px-4 py-3 text-xs text-muted-foreground">
                            {user.created_at ? new Date(user.created_at).toLocaleDateString() : "—"}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={busy || isSelf}
                                onClick={() => handleRoleToggle(user)}
                                className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-40"
                              >
                                {user.role === "admin" ? "Make Doctor" : "Make Admin"}
                              </button>
                              <button
                                type="button"
                                disabled={busy || isSelf}
                                onClick={() => handleStatusToggle(user)}
                                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-40"
                              >
                                {isActive ? (
                                  <>
                                    <UserX className="h-3.5 w-3.5 text-amber-600" /> Disable
                                  </>
                                ) : (
                                  <>
                                    <UserCheck className="h-3.5 w-3.5 text-emerald-600" /> Enable
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={busy || isSelf}
                                onClick={() => handleDelete(user)}
                                aria-label={`Delete ${user.email}`}
                                className="inline-flex items-center rounded-lg border border-destructive/30 bg-destructive/5 p-1.5 text-destructive hover:bg-destructive/10 disabled:opacity-40"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </main>
      </div>
    </ProtectedRoute>
  );
}
