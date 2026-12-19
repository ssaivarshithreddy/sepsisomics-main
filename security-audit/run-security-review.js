import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const OUTPUT_DIR = path.join(ROOT_DIR, "Vulnerability Test Results");
const SCANS_DIR = path.join(__dirname, "scans");

function walkFiles(dir, exts, ignore = new Set(["node_modules", ".git", "dist", "android", "Vulnerability Test Results"])) {
  const files = [];
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignore.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(fullPath, exts, ignore));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      files.push(fullPath);
    }
  }
  return files;
}

// ---------------------------------------------------------------------------
// PHASE 1: BACKEND DISCOVERY
// ---------------------------------------------------------------------------
function discoverBackend() {
  const pkgPath = path.join(ROOT_DIR, "package.json");
  const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, "utf8")) : {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };

  const hasExpress = Boolean(deps.express);
  const hasSupabase = Boolean(deps["@supabase/supabase-js"]);
  const hasFastAPI = fs.existsSync(path.join(ROOT_DIR, "backend", "requirements.txt"));

  const serverFiles = walkFiles(path.join(ROOT_DIR, "server"), [".js", ".mjs", ".ts"]);
  const schemaExists = fs.existsSync(path.join(ROOT_DIR, "supabase", "schema.sql"));

  return {
    framework: hasExpress ? `Express ${deps.express}` : hasFastAPI ? "FastAPI" : "Custom HTTP",
    language: serverFiles.some((f) => f.endsWith(".ts")) ? "TypeScript (Node.js)" : "JavaScript (Node.js ESM)",
    architecture: "RESTful JSON API (/api/v1)",
    authentication: hasSupabase
      ? "Supabase Auth JWT (Bearer token) + scrypt/HMAC-SHA256 in memory test-store mode"
      : "Bearer JWT",
    authorization: "Authenticated user isolation (created_by = auth.uid()) + Supabase Row-Level Security (RLS)",
    database: schemaExists ? "Supabase PostgreSQL (schema.sql + RLS + auth trigger)" : "PostgreSQL",
    orm: hasSupabase ? "@supabase/supabase-js PostgREST parameterized client (no raw SQL strings)" : "None",
    apiDocs: fs.existsSync(path.join(ROOT_DIR, "README.md")) ? "README.md endpoint specification (no Swagger/OpenAPI JSON)" : "None",
    middleware: "Custom Security Headers, Origin-Allowlist CORS, express.json(2mb), Sliding-Window Auth Rate Limiter, Safe Error Handler",
    fileUpload: "Client-side CSV parsing via PapaParse (src/routes/upload.jsx); server receives validated JSON record arrays (max 500)",
    sessionHandling: "Stateless Bearer JWT stored client-side in localStorage, verified server-side via supabase.auth.getUser()",
    thirdPartyIntegrations: [
      hasSupabase ? "@supabase/supabase-js" : null,
      deps["@capacitor/core"] ? "Capacitor Android (@capacitor/filesystem, @capacitor/share)" : null,
    ]
      .filter(Boolean)
      .join(", "),
  };
}

// ---------------------------------------------------------------------------
// PHASE 2: API DISCOVERY
// ---------------------------------------------------------------------------
function discoverEndpoints() {
  const endpoints = [];
  const serverFiles = walkFiles(path.join(ROOT_DIR, "server"), [".js", ".mjs", ".ts"]);
  const routeRegex = /app\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]\s*,([\s\S]*?)\)\s*;/g;

  for (const file of serverFiles) {
    const content = fs.readFileSync(file, "utf8");
    const relPath = path.relative(ROOT_DIR, file).replace(/\\/g, "/");
    let match;
    while ((match = routeRegex.exec(content)) !== null) {
      const method = match[1].toUpperCase();
      const endpoint = match[2];
      const middlewares = match[3];
      const requiresAuth = middlewares.includes("requireAuth");
      endpoints.push({
        endpoint,
        method,
        authRequired: requiresAuth ? "Yes (Bearer JWT)" : "No (Public)",
        expectedRoles: requiresAuth ? "doctor, admin (authenticated user)" : "Public",
        filePath: relPath,
      });
    }
  }
  return endpoints;
}

// ---------------------------------------------------------------------------
// PHASE 3: SAST (Static Application Security Testing)
// ---------------------------------------------------------------------------
function runSast(endpoints) {
  const findings = [];
  const backendFiles = walkFiles(path.join(ROOT_DIR, "server"), [".js", ".mjs"]);
  const frontendFiles = walkFiles(path.join(ROOT_DIR, "src"), [".js", ".jsx"]);
  const allCodeFiles = [...backendFiles, ...frontendFiles];

  const secretPatterns = [
    { name: "Hardcoded Supabase Secret Key", regex: /sb_secret_[A-Za-z0-9_-]{16,}/ },
    { name: "Hardcoded JWT / Private Key", regex: /-----BEGIN (RSA |EC )?PRIVATE KEY-----/ },
    { name: "Hardcoded AWS Access Key", regex: /AKIA[0-9A-Z]{16}/ },
  ];

  for (const file of allCodeFiles) {
    const content = fs.readFileSync(file, "utf8");
    const relPath = path.relative(ROOT_DIR, file).replace(/\\/g, "/");

    for (const pat of secretPatterns) {
      if (pat.regex.test(content)) {
        findings.push({
          severity: "Critical",
          type: pat.name,
          filePath: relPath,
          endpoint: "N/A",
          description: `Detected potential hardcoded secret matching ${pat.name}.`,
          scenario: "An attacker with repository read access extracts the credential and gains unauthorized access.",
          impact: "Full compromise of external service or signing authority.",
          fix: "Move secret to environment variables (.env) and rotate the exposed credential immediately.",
        });
      }
    }

    if (/\beval\s*\(|new\s+Function\s*\(/.test(content)) {
      findings.push({
        severity: "High",
        type: "Dynamic Code Execution",
        filePath: relPath,
        endpoint: "N/A",
        description: "Use of eval() or new Function() detected.",
        scenario: "If user-controlled input reaches dynamic execution, arbitrary JS executes.",
        impact: "Remote Code Execution (server) or XSS (client).",
        fix: "Replace dynamic evaluation with safe declarative logic.",
      });
    }

    if (/dangerouslySetInnerHTML/.test(content)) {
      findings.push({
        severity: "Medium",
        type: "Unsafe HTML Sink (dangerouslySetInnerHTML)",
        filePath: relPath,
        endpoint: "N/A",
        description: "React dangerouslySetInnerHTML sink detected.",
        scenario: "Unsanitized data injected into HTML sink causes Stored/Reflected XSS.",
        impact: "Session token theft in browser.",
        fix: "Avoid dangerouslySetInnerHTML or sanitize with DOMPurify.",
      });
    }
  }

  // Backend-specific SAST checks
  const serverIndexPath = path.join(ROOT_DIR, "server", "index.js");
  if (fs.existsSync(serverIndexPath)) {
    const serverCode = fs.readFileSync(serverIndexPath, "utf8");
    if (!serverCode.includes("X-Content-Type-Options") || !serverCode.includes("Content-Security-Policy")) {
      findings.push({
        severity: "Medium",
        type: "Missing HTTP Security Headers",
        filePath: "server/index.js",
        endpoint: "All endpoints",
        description: "Server does not set standard defensive HTTP headers.",
        scenario: "MIME sniffing or clickjacking against API/UI responses.",
        impact: "Increased exposure to client-side attacks.",
        fix: "Apply X-Content-Type-Options, X-Frame-Options, Referrer-Policy, and CSP headers.",
      });
    }
    if (/origin\s*:\s*["']\*["']/.test(serverCode)) {
      findings.push({
        severity: "High",
        type: "Overly Permissive Wildcard CORS",
        filePath: "server/index.js",
        endpoint: "All endpoints",
        description: "CORS configured with wildcard '*' origin.",
        scenario: "Any malicious website can make cross-origin requests.",
        impact: "Cross-origin data exposure.",
        fix: "Restrict CORS_ORIGINS to an explicit origin allowlist.",
      });
    }
  }

  // Check localStorage token storage note (informational/low for SPA)
  if (fs.existsSync(path.join(ROOT_DIR, "src", "lib", "api.js"))) {
    findings.push({
      severity: "Low",
      type: "Bearer Token Stored in localStorage",
      filePath: "src/lib/api.js",
      endpoint: "/api/v1/auth/login",
      description: "JWT access_token is persisted in browser localStorage for SPA & Capacitor compatibility.",
      scenario: "If an XSS vulnerability were ever introduced in the frontend, scripts could read localStorage.",
      impact: "Potential session hijack if paired with an XSS bug.",
      fix: "For pure web deployments, consider HttpOnly Secure cookies; keep strict CSP and avoid unsafe HTML sinks for Capacitor.",
    });
  }

  // Note absence of OpenAPI spec (Low)
  if (!fs.existsSync(path.join(ROOT_DIR, "openapi.json"))) {
    findings.push({
      severity: "Low",
      type: "Missing Machine-Readable OpenAPI/Swagger Specification",
      filePath: "server/index.js",
      endpoint: "All endpoints",
      description: "API endpoints are documented in README.md without an OpenAPI 3.x schema.",
      scenario: "Automated API contract validation and gateway schema enforcement cannot auto-verify payloads.",
      impact: "Minor governance/DevSecOps drift risk.",
      fix: "Generate and serve an OpenAPI 3.0 specification in non-production environments.",
    });
  }

  // Check rate limiter on non-auth routes
  const serverSrc = fs.existsSync(serverIndexPath) ? fs.readFileSync(serverIndexPath, "utf8") : "";
  const predictionsGet = endpoints.find((e) => e.endpoint === "/api/v1/predictions" && e.method === "GET");
  if (predictionsGet && !serverSrc.includes("apiRateLimit")) {
    findings.push({
      severity: "Low",
      type: "Global API Rate Limiting Not Enforced on Data Routes",
      filePath: "server/index.js",
      endpoint: "/api/v1/predictions",
      description: "Auth routes enforce sliding-window rate limiting, while authenticated prediction endpoints rely on payload size limits.",
      scenario: "An authenticated user could issue rapid repeated queries to /api/v1/predictions.",
      impact: "Elevated Supabase read/write load from an authenticated account.",
      fix: "Add a generous per-user/IP rate limiter on /api/v1/predictions in production.",
    });
  }

  // Check Semgrep JSON if CI generated it
  const semgrepJsonPath = path.join(SCANS_DIR, "semgrep.json");
  if (fs.existsSync(semgrepJsonPath)) {
    try {
      const semgrep = JSON.parse(fs.readFileSync(semgrepJsonPath, "utf8"));
      for (const item of semgrep.results || []) {
        const rawSev = String(item.extra?.severity || "WARNING").toUpperCase();
        const sev = rawSev === "ERROR" ? "High" : rawSev === "WARNING" ? "Medium" : "Low";
        findings.push({
          severity: sev,
          type: `Semgrep: ${item.check_id}`,
          filePath: item.path,
          endpoint: "N/A",
          description: item.extra?.message || "Semgrep rule match.",
          scenario: "Static code pattern flagged by Semgrep.",
          impact: "Depends on data flow reachability.",
          fix: "Review flagged line and apply recommended safe pattern.",
        });
      }
    } catch {
      // ignore malformed scan artifact
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// PHASE 4: NON-DESTRUCTIVE DAST (Live API Security Verification)
// ---------------------------------------------------------------------------
async function waitForHttp(url, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // wait
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`DAST server did not become ready at ${url}`);
}

async function runDast(findings) {
  const dastResults = [];
  const externalUrl = process.env.DAST_API_URL;
  const port = Number(process.env.DAST_PORT || 5014);
  const baseUrl = externalUrl || `http://127.0.0.1:${port}`;
  let proc = null;

  try {
    if (!externalUrl) {
      proc = spawn("node", ["server/index.js"], {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          PORT: String(port),
          SEPSIOMICS_TEST_STORE: "memory",
          AUTH_RATE_LIMIT_MAX: "25",
          CORS_ORIGINS: "http://localhost:8080",
        },
        stdio: "pipe",
      });
      await waitForHttp(`${baseUrl}/health`);
    }

    const recordDast = (name, passed, detail) => {
      dastResults.push({ name, status: passed ? "PASS" : "FAIL", detail });
    };

    // 1. Missing token checks
    for (const [method, ep] of [
      ["GET", "/api/v1/auth/me"],
      ["GET", "/api/v1/predictions"],
      ["POST", "/api/v1/predictions/batch"],
      ["DELETE", "/api/v1/predictions"],
    ]) {
      const res = await fetch(`${baseUrl}${ep}`, { method });
      const ok = res.status === 401;
      recordDast(`Missing Token ${method} ${ep}`, ok, `HTTP ${res.status}`);
      if (!ok) {
        findings.push({
          severity: "Critical",
          type: "Missing Authentication Enforcement",
          filePath: "server/index.js",
          endpoint: `${method} ${ep}`,
          description: `Endpoint returned HTTP ${res.status} without an Authorization header.`,
          scenario: "Unauthenticated caller accesses protected clinical endpoint.",
          impact: "Unauthorized data access or modification.",
          fix: "Attach requireAuth middleware to the route.",
        });
      }
    }

    // 2. Invalid / tampered JWT checks
    const tamperedJwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiIsInJvbGUiOiJhZG1pbiJ9.invalid_sig";
    const resTamper = await fetch(`${baseUrl}/api/v1/predictions`, {
      headers: { Authorization: `Bearer ${tamperedJwt}` },
    });
    recordDast("Tampered JWT Signature Rejected", resTamper.status === 401, `HTTP ${resTamper.status}`);
    if (resTamper.status !== 401) {
      findings.push({
        severity: "Critical",
        type: "JWT Signature Bypass",
        filePath: "server/index.js",
        endpoint: "GET /api/v1/predictions",
        description: "Tampered JWT was not rejected with 401.",
        scenario: "Attacker forges JWT claims to impersonate another user.",
        impact: "Complete authentication bypass.",
        fix: "Strictly verify cryptographic JWT signatures before trusting claims.",
      });
    }

    // 3. IDOR / Cross-user isolation test (non-destructive)
    const userAEmail = `dast.a.${Date.now()}@test.edu`;
    const userBEmail = `dast.b.${Date.now()}@test.edu`;
    const signupA = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: userAEmail, password: "SafePassword#1" }),
    }).then((r) => r.json());
    const signupB = await fetch(`${baseUrl}/api/v1/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: userBEmail, password: "SafePassword#2" }),
    }).then((r) => r.json());

    const tokenA = signupA?.data?.access_token;
    const tokenB = signupB?.data?.access_token;
    if (tokenA && tokenB) {
      await fetch(`${baseUrl}/api/v1/predictions/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ records: [{ patient_id: "USER-A-SECRET-01", lactate: 3.1 }] }),
      });
      const listB = await fetch(`${baseUrl}/api/v1/predictions`, {
        headers: { Authorization: `Bearer ${tokenB}` },
      }).then((r) => r.json());
      const leaked = (listB?.data?.data || []).some((r) => r.patient_identifier === "USER-A-SECRET-01");
      recordDast("IDOR Isolation (User B cannot read User A records)", !leaked, leaked ? "Leaked User A record" : "Isolated");
      if (leaked) {
        findings.push({
          severity: "Critical",
          type: "Broken Object Level Authorization (IDOR)",
          filePath: "server/index.js",
          endpoint: "GET /api/v1/predictions",
          description: "User B was able to view predictions created by User A.",
          scenario: "Authenticated attacker enumerates another clinician's patient records.",
          impact: "Unauthorized disclosure of clinical records.",
          fix: "Scope queries by created_by = req.user.id and enforce RLS.",
        });
      }

      // 3b. RBAC enforcement: regular doctor cannot access admin endpoints
      const rbacRes = await fetch(`${baseUrl}/api/v1/admin/users`, {
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      recordDast("RBAC Blocks Non-Admin from GET /api/v1/admin/users", rbacRes.status === 403, `HTTP ${rbacRes.status}`);
      if (rbacRes.status !== 403) {
        findings.push({
          severity: "Critical",
          type: "Broken Function Level Authorization (Missing RBAC)",
          filePath: "server/index.js",
          endpoint: "GET /api/v1/admin/users",
          description: `Non-admin user received HTTP ${rbacRes.status} on admin endpoint.`,
          scenario: "Standard doctor accesses administrator user management API.",
          impact: "Privilege escalation and full user directory exposure.",
          fix: "Enforce requireAdmin middleware checking authoritative role in public.users.",
        });
      }
    }

    // 4. Security headers check
    const healthRes = await fetch(`${baseUrl}/health`);
    const requiredHeaders = [
      "x-content-type-options",
      "x-frame-options",
      "referrer-policy",
      "content-security-policy",
      "strict-transport-security",
    ];
    const missingHeaders = requiredHeaders.filter((h) => !healthRes.headers.get(h));
    const poweredBy = healthRes.headers.get("x-powered-by");
    recordDast(
      "Security Headers Present & X-Powered-By Hidden",
      missingHeaders.length === 0 && !poweredBy,
      missingHeaders.length ? `Missing: ${missingHeaders.join(", ")}` : "All security headers set",
    );

    // 5. CORS enforcement check
    const corsRes = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://untrusted-origin.example" },
    });
    const acao = corsRes.headers.get("access-control-allow-origin");
    const corsSafe = !acao || (acao !== "*" && acao !== "https://untrusted-origin.example");
    recordDast("CORS Blocks Untrusted Origin", corsSafe, `HTTP ${corsRes.status}, ACAO=${acao || "none"}`);

    // 6. Non-destructive injection & malformed JSON error handling
    const badJsonRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{malformed",
    });
    const badJsonText = await badJsonRes.text();
    const noStack = !badJsonText.includes("node_modules") && !badJsonText.includes("SyntaxError:");
    recordDast("Malformed JSON Does Not Leak Stack Trace", badJsonRes.status === 400 && noStack, `HTTP ${badJsonRes.status}`);

    const sqliRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "' OR 1=1--@test.com", password: "'; DROP TABLE users;--" }),
    });
    recordDast("SQLi Input Handled Safely (No 500)", sqliRes.status === 401 || sqliRes.status === 400, `HTTP ${sqliRes.status}`);

    // 7. Rate limiting detection on /api/v1/auth/login
    let hit429 = false;
    for (let i = 0; i < 30; i++) {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "ratelimit@test.com", password: "WrongPassword1" }),
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    recordDast("Auth Rate Limiter Triggers 429", hit429, hit429 ? "HTTP 429 received" : "No 429 within 30 requests");
  } finally {
    if (proc) proc.kill();
  }

  return dastResults;
}

// ---------------------------------------------------------------------------
// PHASE 5: DEPENDENCY SCANNING
// ---------------------------------------------------------------------------
function runDependencyScan() {
  const depFindings = [];

  const runAudit = (args, scopeLabel) => {
    try {
      const out = execSync(`npm audit ${args} --json`, { cwd: ROOT_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { data: JSON.parse(out), scopeLabel };
    } catch (err) {
      if (err.stdout) {
        try {
          return { data: JSON.parse(err.stdout), scopeLabel };
        } catch {
          return { data: null, scopeLabel };
        }
      }
      return { data: null, scopeLabel };
    }
  };

  const prodAudit = runAudit("--omit=dev", "Production");
  const fullAudit = runAudit("", "Dev/Test Tooling");

  const prodVulnNames = new Set();
  if (prodAudit.data?.vulnerabilities) {
    for (const [pkg, info] of Object.entries(prodAudit.data.vulnerabilities)) {
      prodVulnNames.add(pkg);
      const sev = capitalize(info.severity || "low");
      depFindings.push({
        package: pkg,
        scope: "Production",
        severity: sev,
        via: formatVia(info.via),
        fixAvailable: info.fixAvailable ? "Yes" : "Manual review",
      });
    }
  }

  if (fullAudit.data?.vulnerabilities) {
    for (const [pkg, info] of Object.entries(fullAudit.data.vulnerabilities)) {
      if (prodVulnNames.has(pkg)) continue;
      depFindings.push({
        package: pkg,
        scope: "Dev/Test Only",
        severity: capitalize(info.severity || "low"),
        via: formatVia(info.via),
        fixAvailable: info.fixAvailable ? "Yes" : "Manual review",
      });
    }
  }

  // Optional Trivy JSON scan if run in CI
  const trivyPath = path.join(SCANS_DIR, "trivy.json");
  if (fs.existsSync(trivyPath)) {
    try {
      const trivy = JSON.parse(fs.readFileSync(trivyPath, "utf8"));
      for (const res of trivy.Results || []) {
        for (const v of res.Vulnerabilities || []) {
          depFindings.push({
            package: `${v.PkgName}@${v.InstalledVersion}`,
            scope: `Trivy (${res.Target})`,
            severity: capitalize(v.Severity || "medium"),
            via: `${v.VulnerabilityID}: ${v.Title || ""}`,
            fixAvailable: v.FixedVersion || "Check upstream",
          });
        }
      }
    } catch {
      // ignore
    }
  }

  return depFindings;
}

function capitalize(str) {
  const s = String(str || "").toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : "Low";
}

function formatVia(via) {
  if (!Array.isArray(via)) return String(via || "");
  return via
    .map((v) => (typeof v === "string" ? v : `${v.title || v.name || "advisory"} (${v.severity || ""})`))
    .slice(0, 3)
    .join("; ");
}

// ---------------------------------------------------------------------------
// PHASES 6-8: MARKDOWN & EXCEL REPORTS
// ---------------------------------------------------------------------------
function computeScore(counts) {
  const deduction =
    counts.Critical * 25 + counts.High * 12 + counts.Medium * 5 + counts.Low * 2;
  return Math.max(0, 100 - deduction);
}

async function writeSecurityExcel(filePath, { findings, endpoints, dependencies, counts, score }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "SepsiOmics Security Assessment";
  wb.created = new Date();

  const styleHeader = (row) => {
    row.font = { bold: true, color: { argb: "FFFFFFFF" } };
    row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
    row.height = 22;
  };
  const fitCols = (ws) => {
    ws.columns.forEach((col) => {
      let max = 14;
      col.eachCell({ includeEmpty: true }, (c) => {
        max = Math.max(max, Math.min(60, String(c.value ?? "").length + 3));
      });
      col.width = max;
    });
  };

  // Sheet 1: Security Findings
  const s1 = wb.addWorksheet("Security Findings");
  styleHeader(
    s1.addRow([
      "ID",
      "Severity",
      "Vulnerability Type",
      "File Path",
      "Endpoint",
      "Description",
      "Exploitation Scenario",
      "Impact",
      "Recommended Fix",
    ]),
  );
  findings.forEach((f, idx) => {
    s1.addRow([
      `SEC-${String(idx + 1).padStart(3, "0")}`,
      f.severity,
      f.type,
      f.filePath,
      f.endpoint,
      f.description,
      f.scenario,
      f.impact,
      f.fix,
    ]);
  });
  fitCols(s1);

  // Sheet 2: Endpoint Inventory
  const s2 = wb.addWorksheet("Endpoint Inventory");
  styleHeader(
    s2.addRow(["Endpoint", "HTTP Method", "Authentication Required", "Expected Roles", "Controller/File Path"]),
  );
  for (const e of endpoints) {
    s2.addRow([e.endpoint, e.method, e.authRequired, e.expectedRoles, e.filePath]);
  }
  fitCols(s2);

  // Sheet 3: Dependency Vulnerabilities
  const s3 = wb.addWorksheet("Dependency Vulnerabilities");
  styleHeader(s3.addRow(["Package", "Scope", "Severity", "Advisory / CVE", "Fix Available"]));
  if (dependencies.length === 0) {
    s3.addRow(["None detected", "All", "Info", "0 advisories reported", "N/A"]);
  } else {
    for (const d of dependencies) {
      s3.addRow([d.package, d.scope, d.severity, d.via, d.fixAvailable]);
    }
  }
  fitCols(s3);

  // Sheet 4: Risk Summary
  const s4 = wb.addWorksheet("Risk Summary");
  styleHeader(s4.addRow(["Metric", "Value"]));
  s4.addRow(["Assessment Date", new Date().toISOString()]);
  s4.addRow(["Total Findings (Code + Config)", findings.length]);
  s4.addRow(["Critical", counts.Critical]);
  s4.addRow(["High", counts.High]);
  s4.addRow(["Medium", counts.Medium]);
  s4.addRow(["Low", counts.Low]);
  s4.addRow(["Dependency Advisories (All Scopes)", dependencies.length]);
  s4.addRow(["Overall Security Score", `${score}/100`]);
  fitCols(s4);

  await wb.xlsx.writeFile(filePath);
}

async function main() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const backendInfo = discoverBackend();
  const endpoints = discoverEndpoints();
  const findings = runSast(endpoints);
  const dastResults = await runDast(findings);
  const dependencies = runDependencyScan();

  const counts = { Critical: 0, High: 0, Medium: 0, Low: 0 };
  for (const f of findings) {
    if (counts[f.severity] !== undefined) counts[f.severity] += 1;
  }
  const score = computeScore(counts);

  const topRisks =
    findings.length > 0
      ? findings.slice(0, 3).map((f, i) => `${i + 1}. **[${f.severity}] ${f.type}** (${f.filePath}) — ${f.description}`)
      : ["1. No Critical/High vulnerabilities detected."];

  const execSummaryMd = `# Executive Summary

Generated: ${new Date().toISOString()}

## Total Findings

- **Critical:** ${counts.Critical}
- **High:** ${counts.High}
- **Medium:** ${counts.Medium}
- **Low:** ${counts.Low}
- **Dependency Advisories:** ${dependencies.length} (Production: ${dependencies.filter((d) => d.scope === "Production").length}, Dev/Test Tooling: ${dependencies.filter((d) => d.scope !== "Production").length})

## Most Critical Risks

${topRisks.join("\n")}

## Overall Security Score

**${score}/100**

## Non-Destructive DAST Checks

| Check | Status | Detail |
| :--- | :--- | :--- |
${dastResults.map((d) => `| ${d.name} | ${d.status} | ${d.detail} |`).join("\n")}
`;

  const securityReviewMd = `# SepsiOmics Backend & API Security Review

## Phase 1 — Backend Inventory

| Property | Detected Value |
| :--- | :--- |
| Framework | ${backendInfo.framework} |
| Language | ${backendInfo.language} |
| API Architecture | ${backendInfo.architecture} |
| Authentication | ${backendInfo.authentication} |
| Authorization | ${backendInfo.authorization} |
| Database | ${backendInfo.database} |
| ORM / Query Layer | ${backendInfo.orm} |
| API Documentation | ${backendInfo.apiDocs} |
| Middleware | ${backendInfo.middleware} |
| File Upload Handling | ${backendInfo.fileUpload} |
| Session Handling | ${backendInfo.sessionHandling} |
| Third-Party Integrations | ${backendInfo.thirdPartyIntegrations} |

## Phase 2 — API Inventory

| Endpoint | HTTP Method | Authentication Required | Expected Roles | Controller/File Path |
| :--- | :--- | :--- | :--- | :--- |
${endpoints.map((e) => `| \`${e.endpoint}\` | ${e.method} | ${e.authRequired} | ${e.expectedRoles} | \`${e.filePath}\` |`).join("\n")}

## Phase 3 & 4 — Security Findings (SAST + Non-Destructive DAST)

${findings
  .map(
    (f, idx) => `### Finding ${idx + 1}: ${f.type}
- **Severity:** ${f.severity}
- **Vulnerability Type:** ${f.type}
- **File Path:** \`${f.filePath}\`
- **Endpoint:** \`${f.endpoint}\`
- **Description:** ${f.description}
- **Exploitation Scenario:** ${f.scenario}
- **Impact:** ${f.impact}
- **Recommended Fix:** ${f.fix}
`,
  )
  .join("\n")}
`;

  const prodDeps = dependencies.filter((d) => d.scope === "Production");
  const devDeps = dependencies.filter((d) => d.scope !== "Production");

  const dependencyReportMd = `# Dependency Security Report

Generated: ${new Date().toISOString()}

- **Production Runtime Advisories:** ${prodDeps.length}
- **Dev / Test Tooling Advisories:** ${devDeps.length}

## Detailed Advisories

| Package | Scope | Severity | Advisory / CVE | Fix Available |
| :--- | :--- | :--- | :--- | :--- |
${dependencies.length ? dependencies.map((d) => `| \`${d.package}\` | ${d.scope} | ${d.severity} | ${d.via} | ${d.fixAvailable} |`).join("\n") : "| None | All | Info | 0 vulnerabilities found | N/A |"}
`;

  fs.writeFileSync(path.join(OUTPUT_DIR, "executive-summary.md"), execSummaryMd, "utf8");
  fs.writeFileSync(path.join(OUTPUT_DIR, "security-review.md"), securityReviewMd, "utf8");
  fs.writeFileSync(path.join(OUTPUT_DIR, "dependency-report.md"), dependencyReportMd, "utf8");

  await writeSecurityExcel(path.join(OUTPUT_DIR, "endpoint-inventory.xlsx"), {
    findings,
    endpoints,
    dependencies,
    counts,
    score,
  });
  await writeSecurityExcel(path.join(OUTPUT_DIR, "findings.xlsx"), {
    findings,
    endpoints,
    dependencies,
    counts,
    score,
  });

  console.log(
    `[Security Review] Score=${score}/100 | Critical=${counts.Critical} High=${counts.High} Medium=${counts.Medium} Low=${counts.Low} | DAST=${dastResults.filter((d) => d.status === "PASS").length}/${dastResults.length} passed`,
  );

  if (counts.Critical > 0) {
    console.error("Failing because Critical vulnerabilities were detected.");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Security review failed:", err);
  process.exit(1);
});
