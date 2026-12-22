import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import { getModelInfo, scoreRecordWithComparison } from "../src/lib/ml-engine.js";
import { config, isSupabaseConfigured } from "./env.js";
import { getSupabaseAdmin, getSupabasePublic } from "./supabase.js";
import {
  testDeletePredictions,
  testDeleteUser,
  testGetOverview,
  testGetUserById,
  testInsertPredictions,
  testListPredictions,
  testListUsers,
  testLogin,
  testSignup,
  testUpdateUser,
  verifyTestToken,
} from "./test-store.js";

const app = express();
const useMemoryTestStore = process.env.SEPSIOMICS_TEST_STORE === "memory";
const openapiPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "openapi.json");

app.disable("x-powered-by");

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
  );
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || config.corsOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error(`Origin ${origin} not allowed by CORS`));
    },
    credentials: true,
  }),
);
app.use(express.json({ limit: "2mb" }));

const authRateBuckets = new Map();
const AUTH_RATE_LIMIT_WINDOW_MS = 60_000;
const AUTH_RATE_LIMIT_MAX = Number(process.env.AUTH_RATE_LIMIT_MAX || 60);

function authRateLimit(req, res, next) {
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  const timestamps = (authRateBuckets.get(ip) || []).filter(
    (ts) => now - ts < AUTH_RATE_LIMIT_WINDOW_MS,
  );
  if (timestamps.length >= AUTH_RATE_LIMIT_MAX) {
    res.setHeader("Retry-After", "60");
    return errorResponse(
      res,
      429,
      "rate_limited",
      "Too many authentication attempts. Please try again shortly.",
    );
  }
  timestamps.push(now);
  authRateBuckets.set(ip, timestamps);
  return next();
}

const apiRateBuckets = new Map();
const API_RATE_LIMIT_WINDOW_MS = 60_000;
const API_RATE_LIMIT_MAX = Number(process.env.API_RATE_LIMIT_MAX || 300);

function apiRateLimit(req, res, next) {
  const key = req.user?.id || req.ip || req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  const timestamps = (apiRateBuckets.get(key) || []).filter(
    (ts) => now - ts < API_RATE_LIMIT_WINDOW_MS,
  );
  if (timestamps.length >= API_RATE_LIMIT_MAX) {
    res.setHeader("Retry-After", "60");
    return errorResponse(res, 429, "rate_limited", "Too many API requests. Please try again shortly.");
  }
  timestamps.push(now);
  apiRateBuckets.set(key, timestamps);
  return next();
}

function errorResponse(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

function formatUser(user) {
  const appMeta = user.app_metadata || {};
  const userMeta = user.user_metadata || {};
  return {
    id: user.id,
    email: user.email,
    full_name: userMeta.full_name || null,
    role: appMeta.role || userMeta.role || "doctor",
  };
}

async function ensureUserProfile(user) {
  if (useMemoryTestStore) return;
  const formatted = formatUser(user);
  const admin = getSupabaseAdmin();
  const { data: existing } = await admin
    .from("users")
    .select("id")
    .eq("id", formatted.id)
    .maybeSingle();

  if (existing) {
    const updatePatch = { email: formatted.email };
    if (formatted.full_name) updatePatch.full_name = formatted.full_name;
    const { error } = await admin.from("users").update(updatePatch).eq("id", formatted.id);
    if (error) {
      console.warn("Could not update public.users profile:", error.message);
    }
    return;
  }

  const { error } = await admin.from("users").insert({
    id: formatted.id,
    email: formatted.email,
    full_name: formatted.full_name,
    role: formatted.role,
  });
  if (error) {
    console.warn("Could not insert public.users profile:", error.message);
  }
}

function requireDatabase(_req, res, next) {
  if (useMemoryTestStore || isSupabaseConfigured()) {
    return next();
  }
  return errorResponse(
    res,
    503,
    "supabase_unconfigured",
    "Supabase is not configured. Copy .env.example to .env and add your SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY), and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY).",
  );
}

async function getAuthoritativeProfile(user) {
  if (useMemoryTestStore) {
    return testGetUserById(user.id) || formatUser(user);
  }
  const { data } = await getSupabaseAdmin()
    .from("users")
    .select("id,email,full_name,role,is_active,created_at")
    .eq("id", user.id)
    .maybeSingle();
  if (data) return data;
  return { ...formatUser(user), is_active: true };
}

async function requireAdmin(req, res, next) {
  try {
    const profile = req.profile || (await getAuthoritativeProfile(req.user));
    if (profile.role !== "admin") {
      return errorResponse(res, 403, "forbidden", "Administrator access required.");
    }
    req.profile = profile;
    return next();
  } catch (err) {
    return errorResponse(res, 500, "auth_error", err.message || "Failed to verify role.");
  }
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return errorResponse(res, 401, "missing_token", "Authentication required. Please log in.");
  }

  if (useMemoryTestStore) {
    const user = verifyTestToken(match[1]);
    if (!user) {
      return errorResponse(res, 401, "invalid_token", "Invalid or expired session. Please log in again.");
    }
    const profile = testGetUserById(user.id);
    if (!profile || profile.is_active === false) {
      return errorResponse(res, 403, "account_disabled", "Your account has been disabled by an administrator.");
    }
    req.user = user;
    req.profile = profile;
    return next();
  }

  try {
    const { data, error } = await getSupabasePublic().auth.getUser(match[1]);
    if (error || !data?.user) {
      return errorResponse(res, 401, "invalid_token", "Invalid or expired session. Please log in again.");
    }
    const profile = await getAuthoritativeProfile(data.user);
    if (profile.is_active === false) {
      return errorResponse(res, 403, "account_disabled", "Your account has been disabled by an administrator.");
    }
    req.user = data.user;
    req.profile = profile;
    return next();
  } catch (err) {
    return errorResponse(res, 401, "auth_error", err.message || "Authentication failed.");
  }
}

app.get("/api/v1/openapi.json", (_req, res) => {
  try {
    const spec = JSON.parse(fs.readFileSync(openapiPath, "utf8"));
    return res.json(spec);
  } catch {
    return errorResponse(res, 404, "not_found", "OpenAPI specification not found.");
  }
});

app.get("/api/v1/model/info", (_req, res) => {
  return res.json({
    success: true,
    data: getModelInfo(),
  });
});

app.get("/health", async (_req, res) => {
  if (useMemoryTestStore) {
    return res.json({
      status: "ok",
      service: "SepsiOmics Node API",
      mode: "memory-test-store",
      supabaseConfigured: false,
      database: "ok",
    });
  }

  if (!isSupabaseConfigured()) {
    return res.json({
      status: "ok",
      service: "SepsiOmics Node API",
      supabaseConfigured: false,
      database: "unconfigured",
    });
  }

  try {
    const { error } = await getSupabaseAdmin().from("predictions").select("id").limit(1);
    return res.json({
      status: "ok",
      service: "SepsiOmics Node API",
      supabaseConfigured: true,
      database: error ? "error" : "ok",
      ...(error ? { detail: error.message } : {}),
    });
  } catch (err) {
    return res.json({
      status: "ok",
      service: "SepsiOmics Node API",
      supabaseConfigured: true,
      database: "error",
      detail: err.message,
    });
  }
});

app.post("/api/v1/auth/signup", authRateLimit, requireDatabase, async (req, res) => {
  if (typeof req.body?.email !== "string" || typeof req.body?.password !== "string") {
    return errorResponse(res, 400, "invalid_payload", "Email and password must be strings.");
  }
  const email = req.body.email.trim().toLowerCase();
  const password = req.body.password;
  const fullName = typeof req.body?.full_name === "string" ? req.body.full_name.trim() : "";

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return errorResponse(res, 400, "invalid_email", "Please enter a valid email address.");
  }
  if (password.length < 8) {
    return errorResponse(res, 400, "weak_password", "Password must be at least 8 characters.");
  }

  if (useMemoryTestStore) {
    const result = testSignup(email, password, fullName);
    if (result.error) {
      return errorResponse(res, result.status, "signup_failed", result.error);
    }
    return res.status(201).json({ success: true, data: result });
  }

  try {
    const { data, error } = await getSupabasePublic().auth.signUp({
      email,
      password,
      options: {
        data: fullName ? { full_name: fullName } : undefined,
      },
    });

    if (error) {
      const msg = error.message || "Signup failed.";
      const status = msg.toLowerCase().includes("already") ? 409 : 400;
      return errorResponse(res, status, "signup_failed", msg);
    }

    if (!data.user) {
      return errorResponse(res, 400, "signup_failed", "Account creation failed.");
    }

    await ensureUserProfile(data.user);

    if (!data.session) {
      return res.status(202).json({
        success: true,
        data: {
          emailConfirmationRequired: true,
          message: `Account created! Please check ${email} to confirm your email before logging in.`,
          user: formatUser(data.user),
        },
      });
    }

    return res.status(201).json({
      success: true,
      data: {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        user: formatUser(data.user),
      },
    });
  } catch (err) {
    return errorResponse(res, 500, "signup_error", err.message || "Unable to create account.");
  }
});

app.post("/api/v1/auth/login", authRateLimit, requireDatabase, async (req, res) => {
  if (typeof req.body?.email !== "string" || typeof req.body?.password !== "string") {
    return errorResponse(res, 400, "invalid_payload", "Email and password must be strings.");
  }
  const email = req.body.email.trim().toLowerCase();
  const password = req.body.password;

  if (!email || !password) {
    return errorResponse(res, 400, "missing_credentials", "Email and password are required.");
  }

  if (useMemoryTestStore) {
    const result = testLogin(email, password);
    if (result.error) {
      return errorResponse(res, result.status, "invalid_credentials", result.error);
    }
    return res.json({ success: true, data: result });
  }

  try {
    const { data, error } = await getSupabasePublic().auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data.session || !data.user) {
      return errorResponse(
        res,
        401,
        "invalid_credentials",
        error?.message || "Invalid email or password.",
      );
    }

    await ensureUserProfile(data.user);
    const profile = await getAuthoritativeProfile(data.user);
    if (profile.is_active === false) {
      return errorResponse(
        res,
        403,
        "account_disabled",
        "Your account has been disabled by an administrator.",
      );
    }

    return res.json({
      success: true,
      data: {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        user: profile,
      },
    });
  } catch (err) {
    return errorResponse(res, 500, "login_error", err.message || "Authentication failed.");
  }
});

app.get("/api/v1/auth/me", requireDatabase, requireAuth, (req, res) => {
  return res.json({
    success: true,
    data: req.profile || formatUser(req.user),
  });
});

app.get("/api/v1/predictions", requireDatabase, requireAuth, apiRateLimit, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  if (useMemoryTestStore) {
    return res.json({
      success: true,
      data: {
        data: testListPredictions(req.user.id, limit, offset),
        limit,
        offset,
      },
    });
  }

  try {
    const { data, error } = await getSupabaseAdmin()
      .from("predictions")
      .select("*")
      .eq("created_by", req.user.id)
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) {
      return errorResponse(res, 500, "database_error", error.message);
    }

    return res.json({
      success: true,
      data: {
        data: data || [],
        limit,
        offset,
      },
    });
  } catch (err) {
    return errorResponse(res, 500, "database_error", err.message);
  }
});

app.post("/api/v1/predictions/batch", requireDatabase, requireAuth, apiRateLimit, async (req, res) => {
  const records = req.body?.records;
  if (!Array.isArray(records) || records.length === 0 || records.length > 500) {
    return errorResponse(
      res,
      400,
      "invalid_records",
      "Provide between 1 and 500 patient records.",
    );
  }

  const rows = records.map((record, idx) => {
    const safeRecord = record && typeof record === "object" && !Array.isArray(record) ? record : {};
    const patientIdentifier = String(
      safeRecord.patient_id || safeRecord.id || `Patient ${idx + 1}`,
    );
    const result = scoreRecordWithComparison(safeRecord);
    return {
      patient_identifier: patientIdentifier,
      record: safeRecord,
      result,
      model_version: "hybrid-baseline-ml-v1",
      created_by: req.user.id,
    };
  });

  if (useMemoryTestStore) {
    return res.status(201).json({
      success: true,
      data: testInsertPredictions(rows),
    });
  }

  try {
    await ensureUserProfile(req.user);

    const { data, error } = await getSupabaseAdmin()
      .from("predictions")
      .insert(rows)
      .select("*");

    if (error) {
      return errorResponse(res, 500, "database_error", error.message);
    }

    return res.status(201).json({
      success: true,
      data: data || [],
    });
  } catch (err) {
    return errorResponse(res, 500, "database_error", err.message);
  }
});

app.delete("/api/v1/predictions", requireDatabase, requireAuth, apiRateLimit, async (req, res) => {
  if (useMemoryTestStore) {
    testDeletePredictions(req.user.id);
    return res.status(204).send();
  }

  try {
    const { error } = await getSupabaseAdmin()
      .from("predictions")
      .delete()
      .eq("created_by", req.user.id);

    if (error) {
      return errorResponse(res, 500, "database_error", error.message);
    }

    return res.status(204).send();
  } catch (err) {
    return errorResponse(res, 500, "database_error", err.message);
  }
});

// ---------------------------------------------------------------------------
// ADMIN USER MANAGEMENT API (requires role === 'admin')
// ---------------------------------------------------------------------------
app.get("/api/v1/admin/overview", requireDatabase, requireAuth, requireAdmin, async (_req, res) => {
  if (useMemoryTestStore) {
    return res.json({ success: true, data: testGetOverview() });
  }
  try {
    const admin = getSupabaseAdmin();
    const { data: users, error: userErr } = await admin.from("users").select("role,is_active");
    if (userErr) return errorResponse(res, 500, "database_error", userErr.message);
    const { count: predCount, error: predErr } = await admin
      .from("predictions")
      .select("id", { count: "exact", head: true });
    if (predErr) return errorResponse(res, 500, "database_error", predErr.message);

    const rows = users || [];
    return res.json({
      success: true,
      data: {
        total_users: rows.length,
        active_users: rows.filter((u) => u.is_active !== false).length,
        admin_users: rows.filter((u) => u.role === "admin").length,
        doctor_users: rows.filter((u) => u.role === "doctor").length,
        total_predictions: predCount || 0,
      },
    });
  } catch (err) {
    return errorResponse(res, 500, "database_error", err.message);
  }
});

app.get("/api/v1/admin/users", requireDatabase, requireAuth, requireAdmin, async (_req, res) => {
  if (useMemoryTestStore) {
    return res.json({ success: true, data: testListUsers() });
  }
  try {
    const admin = getSupabaseAdmin();
    const { data: users, error: userErr } = await admin
      .from("users")
      .select("id,email,full_name,role,is_active,created_at")
      .order("created_at", { ascending: false });
    if (userErr) return errorResponse(res, 500, "database_error", userErr.message);

    const { data: preds, error: predErr } = await admin.from("predictions").select("created_by");
    if (predErr) return errorResponse(res, 500, "database_error", predErr.message);

    const counts = new Map();
    for (const p of preds || []) {
      if (p.created_by) counts.set(p.created_by, (counts.get(p.created_by) || 0) + 1);
    }

    const enriched = (users || []).map((u) => ({
      ...u,
      predictions_count: counts.get(u.id) || 0,
    }));
    return res.json({ success: true, data: enriched });
  } catch (err) {
    return errorResponse(res, 500, "database_error", err.message);
  }
});

app.patch("/api/v1/admin/users/:id", requireDatabase, requireAuth, requireAdmin, async (req, res) => {
  const targetId = req.params.id;
  const patch = {};
  if (req.body?.role !== undefined) {
    if (req.body.role !== "doctor" && req.body.role !== "admin") {
      return errorResponse(res, 400, "invalid_role", "Role must be 'doctor' or 'admin'.");
    }
    patch.role = req.body.role;
  }
  if (req.body?.is_active !== undefined) {
    if (typeof req.body.is_active !== "boolean") {
      return errorResponse(res, 400, "invalid_status", "is_active must be a boolean.");
    }
    patch.is_active = req.body.is_active;
  }
  if (Object.keys(patch).length === 0) {
    return errorResponse(res, 400, "empty_update", "Provide role or is_active to update.");
  }
  if (targetId === req.user.id && (patch.role === "doctor" || patch.is_active === false)) {
    return errorResponse(res, 400, "self_lockout", "You cannot demote or disable your own admin account.");
  }

  if (useMemoryTestStore) {
    const updated = testUpdateUser(targetId, patch);
    if (!updated) return errorResponse(res, 404, "not_found", "User not found.");
    return res.json({ success: true, data: updated });
  }

  try {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from("users")
      .update(patch)
      .eq("id", targetId)
      .select("id,email,full_name,role,is_active,created_at")
      .maybeSingle();
    if (error) return errorResponse(res, 500, "database_error", error.message);
    if (!data) return errorResponse(res, 404, "not_found", "User not found.");
    if (patch.role) {
      await admin.auth.admin.updateUserById(targetId, { app_metadata: { role: patch.role } });
    }
    return res.json({ success: true, data });
  } catch (err) {
    return errorResponse(res, 500, "database_error", err.message);
  }
});

app.delete("/api/v1/admin/users/:id", requireDatabase, requireAuth, requireAdmin, async (req, res) => {
  const targetId = req.params.id;
  if (targetId === req.user.id) {
    return errorResponse(res, 400, "self_delete", "You cannot delete your own admin account.");
  }

  if (useMemoryTestStore) {
    const deleted = testDeleteUser(targetId);
    if (!deleted) return errorResponse(res, 404, "not_found", "User not found.");
    return res.status(204).send();
  }

  try {
    const admin = getSupabaseAdmin();
    const { error: authErr } = await admin.auth.admin.deleteUser(targetId);
    if (authErr) return errorResponse(res, 500, "database_error", authErr.message);
    await admin.from("users").delete().eq("id", targetId);
    return res.status(204).send();
  } catch (err) {
    return errorResponse(res, 500, "database_error", err.message);
  }
});

app.use((err, _req, res, _next) => {
  if (err?.message?.includes("CORS")) {
    return errorResponse(res, 403, "cors_forbidden", "Origin not allowed by CORS policy.");
  }
  return errorResponse(res, 400, "bad_request", "Invalid request.");
});

app.listen(config.port, () => {
  console.log(`SepsiOmics Node API listening on http://localhost:${config.port}`);
  if (useMemoryTestStore) {
    console.log("Running with SEPSIOMICS_TEST_STORE=memory");
  } else if (!isSupabaseConfigured()) {
    console.warn("Warning: Supabase credentials are not configured in .env yet.");
  }
});
