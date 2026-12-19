import { Capacitor } from "@capacitor/core";

const SESSION_KEY = "sepsiomics:session";
const CUSTOM_API_KEY = "sepsiomics:api_url";
const NATIVE_USERS_KEY = "sepsiomics:native_users";

export function isNativeApp() {
  return Capacitor.isNativePlatform();
}

export function normalizeApiUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/api/v1") ? trimmed : `${trimmed}/api/v1`;
}

export function getCustomApiUrl() {
  try {
    return localStorage.getItem(CUSTOM_API_KEY) || "";
  } catch {
    return "";
  }
}

export function setCustomApiUrl(url) {
  const normalized = normalizeApiUrl(url);
  if (normalized) {
    localStorage.setItem(CUSTOM_API_KEY, normalized);
  } else {
    localStorage.removeItem(CUSTOM_API_KEY);
  }
  return getApiBaseUrl();
}

export function getApiBaseUrl() {
  if (typeof window !== "undefined" && window.__SEPSIOMICS_API_URL__) {
    return window.__SEPSIOMICS_API_URL__;
  }
  const custom = getCustomApiUrl();
  if (custom) return custom;
  if (import.meta.env.VITE_API_BASE_URL) {
    return import.meta.env.VITE_API_BASE_URL;
  }
  if (isNativeApp()) {
    return "http://10.0.2.2:5000/api/v1";
  }
  if (
    typeof window !== "undefined" &&
    (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost")
  ) {
    return "/api/v1";
  }
  return "http://localhost:5000/api/v1";
}

export async function testServerHealth(rawUrl) {
  const apiUrl = normalizeApiUrl(rawUrl) || getApiBaseUrl();
  const healthUrl = apiUrl.replace(/\/api\/v1$/, "") + "/health";
  const res = await fetch(healthUrl, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) {
    throw new Error(`Server responded with HTTP ${res.status}`);
  }
  return res.json();
}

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
  const baseUrl = getApiBaseUrl();
  const session = getSession();
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  if (session?.access_token) {
    headers.set("Authorization", `Bearer ${session.access_token}`);
  }

  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, { ...init, headers });
  } catch {
    throw new Error(
      `Unable to reach backend server (${baseUrl}). ${isNativeApp() ? "Check Server URL settings or use Offline Device Mode." : "Start the Node.js server first."}`,
    );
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

async function hashNativePassword(password, salt) {
  const input = `${salt}:${password}`;
  if (globalThis.crypto?.subtle) {
    const encoded = new TextEncoder().encode(input);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Fallback deterministic mixing if WebView lacks crypto.subtle
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function getNativeUsers() {
  try {
    return JSON.parse(localStorage.getItem(NATIVE_USERS_KEY) || "{}");
  } catch {
    return {};
  }
}

export async function signupOfflineDevice(email, password, fullName = "") {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error("Please enter a valid email address.");
  }
  if (String(password || "").length < 8) {
    throw new Error("Password must be at least 8 characters.");
  }
  const users = getNativeUsers();
  if (users[cleanEmail]) {
    throw new Error("An account with this email already exists on this device.");
  }
  const salt = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const passwordHash = await hashNativePassword(password, salt);
  const user = {
    id: `device-${cleanEmail}`,
    email: cleanEmail,
    full_name: fullName.trim() || null,
    role: "doctor",
  };
  users[cleanEmail] = { ...user, salt, passwordHash };
  localStorage.setItem(NATIVE_USERS_KEY, JSON.stringify(users));
  const session = { access_token: `offline-device-token:${user.id}`, user };
  setSession(session);
  return session;
}

export async function loginOfflineDevice(email, password) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const users = getNativeUsers();
  const entry = users[cleanEmail];
  if (!entry) {
    throw new Error("Invalid email or password.");
  }
  const actualHash = await hashNativePassword(password, entry.salt);
  if (actualHash !== entry.passwordHash) {
    throw new Error("Invalid email or password.");
  }
  const session = {
    access_token: `offline-device-token:${entry.id}`,
    user: { id: entry.id, email: entry.email, full_name: entry.full_name, role: entry.role },
  };
  setSession(session);
  return session;
}

export function logout() {
  clearSession();
}

export async function getAdminOverview() {
  return apiRequest("/admin/overview");
}

export async function getAdminUsers() {
  return apiRequest("/admin/users");
}

export async function updateAdminUser(userId, patch) {
  return apiRequest(`/admin/users/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteAdminUser(userId) {
  return apiRequest(`/admin/users/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
}
