import cors from "cors";
import express from "express";
import { scoreRecord } from "../src/lib/sepsis-model.js";
import { config, isSupabaseConfigured } from "./env.js";
import { getSupabaseAdmin, getSupabasePublic } from "./supabase.js";
import {
  testDeletePredictions,
  testInsertPredictions,
  testListPredictions,
  testLogin,
  testSignup,
  verifyTestToken,
} from "./test-store.js";

const app = express();
const useMemoryTestStore = process.env.SEPSIOMICS_TEST_STORE === "memory";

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
  const { error } = await getSupabaseAdmin()
    .from("users")
    .upsert(
      {
        id: formatted.id,
        email: formatted.email,
        full_name: formatted.full_name,
        role: formatted.role,
      },
      { onConflict: "id" },
    );
  if (error) {
    console.warn("Could not sync public.users profile:", error.message);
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
    req.user = user;
    return next();
  }

  try {
    const { data, error } = await getSupabasePublic().auth.getUser(match[1]);
    if (error || !data?.user) {
      return errorResponse(res, 401, "invalid_token", "Invalid or expired session. Please log in again.");
    }
    req.user = data.user;
    return next();
  } catch (err) {
    return errorResponse(res, 401, "auth_error", err.message || "Authentication failed.");
  }
}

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

    return res.json({
      success: true,
      data: {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        user: formatUser(data.user),
      },
    });
  } catch (err) {
    return errorResponse(res, 500, "login_error", err.message || "Authentication failed.");
  }
});

app.get("/api/v1/auth/me", requireDatabase, requireAuth, (req, res) => {
  return res.json({
    success: true,
    data: formatUser(req.user),
  });
});

app.get("/api/v1/predictions", requireDatabase, requireAuth, async (req, res) => {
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

app.post("/api/v1/predictions/batch", requireDatabase, requireAuth, async (req, res) => {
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
    const result = scoreRecord(safeRecord);
    return {
      patient_identifier: patientIdentifier,
      record: safeRecord,
      result,
      model_version: "multi-omics-v1",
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

app.delete("/api/v1/predictions", requireDatabase, requireAuth, async (req, res) => {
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
