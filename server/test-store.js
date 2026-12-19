import crypto from "node:crypto";

const usersByEmail = new Map();
const predictions = [];
const tokenSecret = crypto.randomBytes(32);

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  const [salt, expectedHex] = String(stored || "").split(":");
  if (!salt || !expectedHex) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function signToken(user) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      role: user.role,
      full_name: user.full_name,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", tokenSecret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

export function verifyTestToken(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const [header, payloadB64, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", tokenSecret)
    .update(`${header}.${payloadB64}`)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (!payload.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      id: payload.sub,
      email: payload.email,
      app_metadata: { role: payload.role || "doctor" },
      user_metadata: { full_name: payload.full_name || null },
    };
  } catch {
    return null;
  }
}

export function testSignup(email, password, fullName) {
  if (usersByEmail.has(email)) {
    return { error: "User already registered", status: 409 };
  }
  const user = {
    id: crypto.randomUUID(),
    email,
    full_name: fullName || null,
    role: "doctor",
    is_active: true,
    created_at: new Date().toISOString(),
    passwordHash: hashPassword(password),
  };
  usersByEmail.set(email, user);
  const accessToken = signToken(user);
  return {
    user: { id: user.id, email: user.email, full_name: user.full_name, role: user.role, is_active: user.is_active },
    access_token: accessToken,
    refresh_token: signToken(user),
  };
}

export function testLogin(email, password) {
  const user = usersByEmail.get(email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return { error: "Invalid email or password.", status: 401 };
  }
  if (user.is_active === false) {
    return { error: "Your account has been disabled by an administrator.", status: 403 };
  }
  const accessToken = signToken(user);
  return {
    user: { id: user.id, email: user.email, full_name: user.full_name, role: user.role, is_active: user.is_active },
    access_token: accessToken,
    refresh_token: signToken(user),
  };
}

export function testGetUserById(userId) {
  for (const user of usersByEmail.values()) {
    if (user.id === userId) {
      return {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        is_active: user.is_active !== false,
        created_at: user.created_at,
      };
    }
  }
  return null;
}

export function testListUsers() {
  const counts = new Map();
  for (const p of predictions) {
    counts.set(p.created_by, (counts.get(p.created_by) || 0) + 1);
  }
  return Array.from(usersByEmail.values())
    .map((u) => ({
      id: u.id,
      email: u.email,
      full_name: u.full_name,
      role: u.role,
      is_active: u.is_active !== false,
      created_at: u.created_at,
      predictions_count: counts.get(u.id) || 0,
    }))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

export function testUpdateUser(userId, patch) {
  for (const user of usersByEmail.values()) {
    if (user.id === userId) {
      if (patch.role === "doctor" || patch.role === "admin") user.role = patch.role;
      if (typeof patch.is_active === "boolean") user.is_active = patch.is_active;
      return testGetUserById(userId);
    }
  }
  return null;
}

export function testDeleteUser(userId) {
  for (const [email, user] of usersByEmail.entries()) {
    if (user.id === userId) {
      usersByEmail.delete(email);
      testDeletePredictions(userId);
      return true;
    }
  }
  return false;
}

export function testGetOverview() {
  const all = testListUsers();
  return {
    total_users: all.length,
    active_users: all.filter((u) => u.is_active).length,
    admin_users: all.filter((u) => u.role === "admin").length,
    doctor_users: all.filter((u) => u.role === "doctor").length,
    total_predictions: predictions.length,
  };
}

export function testListPredictions(userId, limit, offset) {
  const userRows = predictions
    .filter((p) => p.created_by === userId)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return userRows.slice(offset, offset + limit);
}

export function testInsertPredictions(rows) {
  const now = new Date().toISOString();
  const inserted = rows.map((r) => ({
    id: crypto.randomUUID(),
    patient_id: null,
    patient_identifier: r.patient_identifier,
    record: r.record,
    result: r.result,
    model_version: r.model_version,
    created_by: r.created_by,
    created_at: now,
  }));
  predictions.push(...inserted);
  return inserted;
}

export function testDeletePredictions(userId) {
  for (let i = predictions.length - 1; i >= 0; i--) {
    if (predictions[i].created_by === userId) {
      predictions.splice(i, 1);
    }
  }
}
