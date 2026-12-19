import { Navigate, useRouterState } from "@tanstack/react-router";
import { getSession } from "@/lib/api";

export function ProtectedRoute({ children }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const session = getSession();

  if (!session?.access_token) {
    return <Navigate to="/login" search={{ redirect: pathname }} replace />;
  }

  return children;
}
