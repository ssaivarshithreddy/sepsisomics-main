import { Navigate, useRouterState } from "@tanstack/react-router";
import { getSession } from "@/lib/api";

export function ProtectedRoute({ children }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const session = getSession();

  if (!session?.access_token) {
    const safeRedirect =
      pathname && pathname !== "/login" && pathname !== "/signup" ? pathname : "/upload";
    return <Navigate to="/login" search={{ redirect: safeRedirect }} replace />;
  }

  return children;
}
