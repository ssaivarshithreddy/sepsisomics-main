const API_BASE_URL =
  (typeof window !== "undefined" && window.__SEPSIOMICS_API_URL__) ||
  import.meta.env.VITE_API_BASE_URL ||
  (typeof window !== "undefined" &&
  (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost")
    ? "/api/v1"
    : "http://localhost:5000/api/v1");
const SESSION_KEY = "sepsiomics:session";

export function getSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

export async function apiRequest(path, init = {}) {
  const session = getSession();
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  if (session?.access_token) {
    headers.set("Authorization", `Bearer ${session.access_token}`);
  }

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, { ...init, headers });
  } catch {
    throw new Error(`Unable to reach backend server (${API_BASE_URL}). Start the Node.js server first.`);
  }

  if (response.status === 204) {
    return undefined;
  }

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && session?.access_token) {
      clearSession();
    }
    const message = body?.error?.message ?? body?.detail ?? "Request failed";
    throw new Error(message);
  }

  return body?.data;
}

export async function login(email, password) {
  const session = await apiRequest("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  setSession(session);
  return session;
}

export async function signup(email, password, fullName = "") {
  const data = await apiRequest("/auth/signup", {
    method: "POST",
    body: JSON.stringify({ email, password, full_name: fullName }),
  });
  if (data?.access_token) {
    setSession(data);
  }
  return data;
}

export function logout() {
  clearSession();
}
