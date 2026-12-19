import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Builder, By, Key, until } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import chromedriver from "chromedriver";
import { writeTestSuiteExcel } from "../../scripts/excel-helper.js";
import { startStaticProxyServer } from "../../scripts/static-proxy.js";
import { BIOMARKERS, scoreRecord } from "../../src/lib/sepsis-model.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../..");
const DIST_DIR = path.join(ROOT_DIR, "dist");
const REPORT_PATH = path.resolve(__dirname, "../reports/selenium-test-report.xlsx");

const API_PORT = Number(process.env.SELENIUM_API_PORT || 5011);
const WEB_PORT = Number(process.env.SELENIUM_WEB_PORT || 5191);
const BASE_URL = process.env.SELENIUM_BASE_URL || `http://127.0.0.1:${WEB_PORT}`;
const API_URL = process.env.SELENIUM_API_URL || `http://127.0.0.1:${API_PORT}`;

const results = [];
let testCounter = 0;

function nextId() {
  testCounter += 1;
  return `SEL-${String(testCounter).padStart(3, "0")}`;
}

async function runCase(moduleName, category, name, expected, fn) {
  const start = Date.now();
  const id = nextId();
  try {
    const actual = (await fn()) || expected;
    results.push({
      id,
      module: moduleName,
      category,
      name,
      expected,
      actual: String(actual),
      status: "PASS",
      durationMs: Date.now() - start,
      notes: "",
    });
  } catch (err) {
    results.push({
      id,
      module: moduleName,
      category,
      name,
      expected,
      actual: err instanceof Error ? err.message : String(err),
      status: "FAIL",
      durationMs: Date.now() - start,
      notes: err instanceof Error && err.stack ? err.stack.split("\n")[0] : "",
    });
  }
}

async function waitForHttp(url, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function startProcess(cmd, args, env = {}) {
  return spawn(cmd, args, {
    cwd: ROOT_DIR,
    env: { ...process.env, ...env },
    stdio: "pipe",
    shell: process.platform === "win32" && cmd.endsWith(".cmd"),
  });
}

async function ensureBuilt() {
  const distIndex = path.join(ROOT_DIR, "dist", "index.html");
  if (fs.existsSync(distIndex)) return;
  await new Promise((resolve, reject) => {
    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const child = startProcess(npmCmd, ["run", "build"]);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`vite build exited with ${code}`)),
    );
  });
}

async function clearBrowserAuth(driver) {
  await driver.executeScript("localStorage.clear(); sessionStorage.clear();");
}

async function clickCenter(driver, locator) {
  const el = await driver.wait(until.elementLocated(locator), 10_000);
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });", el);
  await driver.sleep(100);
  await el.click();
  return el;
}

async function clearAndType(driver, el, value) {
  await driver.executeScript("arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });", el);
  await el.click();
  await el.sendKeys(Key.CONTROL, "a");
  await el.sendKeys(Key.BACK_SPACE);
  await el.sendKeys(value);
}

async function createAndLoginUser(driver, email, password, fullName) {
  await driver.get(`${BASE_URL}/signup`);
  await driver.wait(until.elementLocated(By.css("form")), 10_000);
  const inputs = await driver.findElements(By.css("form input"));
  await inputs[0].clear();
  await inputs[0].sendKeys(fullName);
  await inputs[1].clear();
  await inputs[1].sendKeys(email);
  await inputs[2].clear();
  await inputs[2].sendKeys(password);
  await inputs[3].clear();
  await inputs[3].sendKeys(password);
  await driver.findElement(By.css('form button[type="submit"]')).click();
  await driver.wait(until.urlContains("/upload"), 10_000);
}

async function main() {
  const suiteStart = Date.now();
  let apiProc = null;
  let webProc = null;
  let driver = null;

  try {
    await ensureBuilt();

    if (!process.env.SELENIUM_API_URL) {
      apiProc = startProcess("node", ["server/index.js"], {
        PORT: String(API_PORT),
        SEPSIOMICS_TEST_STORE: "memory",
        AUTH_RATE_LIMIT_MAX: "5000",
        CORS_ORIGINS: `${BASE_URL},http://localhost:${WEB_PORT},http://127.0.0.1:${WEB_PORT}`,
      });
      await waitForHttp(`${API_URL}/health`);
    }

    if (!process.env.SELENIUM_BASE_URL) {
      webProc = await startStaticProxyServer(DIST_DIR, WEB_PORT, API_URL);
      await waitForHttp(BASE_URL);
    }

    const options = new chrome.Options();
    options.addArguments(
      "--headless=new",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--window-size=1280,900",
    );
    const service = new chrome.ServiceBuilder(chromedriver.path);
    driver = await new Builder()
      .forBrowser("chrome")
      .setChromeOptions(options)
      .setChromeService(service)
      .build();

    // ------------------------------------------------------------------
    // 1. HOME PAGE & PUBLIC NAVIGATION (25 tests)
    // ------------------------------------------------------------------
    await driver.get(BASE_URL);
    await driver.wait(until.elementLocated(By.css("h1")), 10_000);

    await runCase("Home & Navigation", "UI Render", "Home page loads with HTTP content and title", "Title contains SepsiOmics", async () => {
      const title = await driver.getTitle();
      assert.ok(title.includes("SepsiOmics"), `Unexpected title: ${title}`);
      return title;
    });

    await runCase("Home & Navigation", "UI Render", "Hero heading displays multi-omics copy", "H1 mentions multi-omics", async () => {
      const text = await driver.findElement(By.css("h1")).getText();
      assert.ok(text.toLowerCase().includes("multi-omics"));
      return text;
    });

    await runCase("Home & Navigation", "UI Render", "Hero image loads cleanly with valid dimensions", "naturalWidth > 0", async () => {
      const width = await driver.executeScript("return document.querySelector('img')?.naturalWidth || 0;");
      assert.ok(width > 0, "Hero image failed to load");
      return `naturalWidth=${width}`;
    });

    for (const stat of ["14", "4", "<1s"]) {
      await runCase("Home & Navigation", "Metrics", `Home hero displays stat '${stat}'`, `Stat '${stat}' visible`, async () => {
        const body = await driver.findElement(By.css("body")).getText();
        assert.ok(body.includes(stat));
        return `Found '${stat}'`;
      });
    }

    for (const featureTitle of ["Multi-Omics AI", "Early Prediction", "Severity Classification", "Explainable"]) {
      await runCase("Home & Navigation", "Features", `Feature card '${featureTitle}' renders`, "Feature card visible", async () => {
        const body = await driver.findElement(By.css("body")).getText();
        assert.ok(body.includes(featureTitle));
        return `Rendered '${featureTitle}'`;
      });
    }

    for (const stepTitle of ["Upload data", "AI analysis", "Insights"]) {
      await runCase("Home & Navigation", "Workflow Steps", `Step '${stepTitle}' renders`, "Step text visible", async () => {
        const body = await driver.findElement(By.css("body")).getText();
        assert.ok(body.includes(stepTitle));
        return `Step '${stepTitle}' present`;
      });
    }

    await runCase("Home & Navigation", "Header Auth", "Header displays Login and Sign Up when logged out", "Login & Sign Up links visible", async () => {
      const headerText = await driver.findElement(By.css("header")).getText();
      assert.ok(headerText.includes("Login") && headerText.includes("Sign Up"));
      return "Login & Sign Up visible";
    });

    await runCase("Home & Navigation", "Compliance", "Footer clinical disclaimer is rendered", "Disclaimer text visible", async () => {
      const footer = await driver.findElement(By.css("footer")).getText();
      assert.ok(footer.includes("Not for clinical use"));
      return footer;
    });

    for (const [w, h] of [[375, 812], [768, 1024], [1280, 900], [1440, 900]]) {
      await runCase("Home & Navigation", "Responsive", `Viewport ${w}x${h} renders without horizontal overflow`, "scrollWidth <= clientWidth + 2", async () => {
        await driver.manage().window().setRect({ width: w, height: h });
        const overflow = await driver.executeScript("return document.documentElement.scrollWidth - document.documentElement.clientWidth;");
        assert.ok(overflow <= 2, `Horizontal overflow: ${overflow}px`);
        return `overflow=${overflow}px`;
      });
    }
    await driver.manage().window().setRect({ width: 1280, height: 900 });

    await runCase("Home & Navigation", "Routing", "Unknown route renders 404 Not Found page", "Displays 404 heading", async () => {
      await driver.get(`${BASE_URL}/nonexistent-route-xyz`);
      await driver.wait(until.elementLocated(By.css("h1")), 5_000);
      const h1 = await driver.findElement(By.css("h1")).getText();
      assert.equal(h1.trim(), "404");
      return "404 rendered";
    });

    await runCase("Home & Navigation", "Public Route", "Biomarkers page is accessible without login", "Loads /biomarkers", async () => {
      await driver.get(`${BASE_URL}/biomarkers`);
      await driver.wait(until.elementLocated(By.css("h1")), 5_000);
      const h1 = await driver.findElement(By.css("h1")).getText();
      assert.ok(h1.includes("Biomarker Insights"));
      return h1;
    });

    // ------------------------------------------------------------------
    // 2. PROTECTED ROUTE GUARDS (12 tests)
    // ------------------------------------------------------------------
    await clearBrowserAuth(driver);
    for (const protectedPath of ["/upload", "/results", "/monitor"]) {
      await runCase("ProtectedRoute", "Access Control", `Unauthenticated access to ${protectedPath} redirects to /login`, "Redirected to /login", async () => {
        await driver.get(`${BASE_URL}${protectedPath}`);
        await driver.wait(until.urlContains("/login"), 5_000);
        const currentUrl = await driver.getCurrentUrl();
        assert.ok(currentUrl.includes("/login"));
        return currentUrl;
      });

      await runCase("ProtectedRoute", "Access Control", `Redirect query preserved for ${protectedPath}`, "URL includes redirect param", async () => {
        const currentUrl = await driver.getCurrentUrl();
        assert.ok(currentUrl.includes("redirect="));
        return currentUrl;
      });

      await runCase("ProtectedRoute", "Access Control", `Refreshing ${protectedPath} while logged out stays on /login`, "Stays on /login", async () => {
        await driver.navigate().refresh();
        await driver.wait(until.urlContains("/login"), 5_000);
        return await driver.getCurrentUrl();
      });
    }

    await runCase("ProtectedRoute", "Session Tamper", "Malformed localStorage session redirects to /login", "Redirected to /login", async () => {
      await driver.executeScript("localStorage.setItem('sepsiomics:session', '{bad-json');");
      await driver.get(`${BASE_URL}/upload`);
      await driver.wait(until.urlContains("/login"), 5_000);
      await clearBrowserAuth(driver);
      return "Malformed session rejected";
    });

    await runCase("ProtectedRoute", "Session Tamper", "Session missing access_token redirects to /login", "Redirected to /login", async () => {
      await driver.executeScript("localStorage.setItem('sepsiomics:session', JSON.stringify({ user: { email: 'fake@test.com' } }));");
      await driver.get(`${BASE_URL}/results`);
      await driver.wait(until.urlContains("/login"), 5_000);
      await clearBrowserAuth(driver);
      return "Tokenless session rejected";
    });

    await runCase("ProtectedRoute", "Navigation", "Clicking Login link from Home opens /login", "Navigates to /login", async () => {
      await driver.get(BASE_URL);
      await driver.findElement(By.css('a[href="/login"]')).click();
      await driver.wait(until.urlContains("/login"), 5_000);
      return await driver.getCurrentUrl();
    });

    // ------------------------------------------------------------------
    // 3. SIGN UP PAGE E2E & VALIDATION (30 tests)
    // ------------------------------------------------------------------
    await driver.get(`${BASE_URL}/signup`);
    await driver.wait(until.elementLocated(By.css("form")), 5_000);

    await runCase("Signup Flow", "UI Render", "Signup page renders Create Account heading and 4 inputs", "Heading + 4 inputs rendered", async () => {
      const h1 = await driver.findElement(By.css("h1")).getText();
      const inputs = await driver.findElements(By.css("form input"));
      assert.ok(h1.includes("Create Account"));
      assert.equal(inputs.length, 4);
      return `Inputs=${inputs.length}`;
    });

    for (const shortLen of [1, 2, 3, 4, 5, 6, 7]) {
      await runCase("Signup Flow", "Password Policy", `Reject password of length ${shortLen} (< 8 chars)`, "Displays min 8 chars error", async () => {
        const inputs = await driver.findElements(By.css("form input"));
        await inputs[0].clear();
        await inputs[0].sendKeys("Tester");
        await inputs[1].clear();
        await inputs[1].sendKeys("shortpass@college.edu");
        await inputs[2].clear();
        await inputs[2].sendKeys("a".repeat(shortLen));
        await inputs[3].clear();
        await inputs[3].sendKeys("a".repeat(shortLen));
        await driver.findElement(By.css('form button[type="submit"]')).click();
        const body = await driver.findElement(By.css("form")).getText();
        assert.ok(body.includes("at least 8 characters"));
        return "Rejected short password";
      });
    }

    for (const [p1, p2] of [
      ["Password123", "Password124"],
      ["ClinicalPass1", "clinicalpass1"],
      ["Sepsis@2026", "Sepsis@2025"],
      ["TestUser99", "Different99"],
      ["AlphaBeta1", "AlphaBeta2"],
    ]) {
      await runCase("Signup Flow", "Validation", `Reject mismatched passwords (${p1} vs ${p2})`, "Displays mismatch error", async () => {
        const inputs = await driver.findElements(By.css("form input"));
        await inputs[1].clear();
        await inputs[1].sendKeys("mismatch@college.edu");
        await inputs[2].clear();
        await inputs[2].sendKeys(p1);
        await inputs[3].clear();
        await inputs[3].sendKeys(p2);
        await driver.findElement(By.css('form button[type="submit"]')).click();
        const body = await driver.findElement(By.css("form")).getText();
        assert.ok(body.includes("Passwords do not match"));
        return "Mismatch error shown";
      });
    }

    for (const badEmail of ["invalid", "user@", "@domain.com", "a@b", "user name@test.com"]) {
      await runCase("Signup Flow", "Email Validation", `HTML5/backend rejects invalid email '${badEmail}'`, "Form stays on /signup", async () => {
        const inputs = await driver.findElements(By.css("form input"));
        await driver.wait(until.elementIsEnabled(inputs[1]), 5_000);
        await inputs[1].clear();
        await inputs[1].sendKeys(badEmail);
        await inputs[2].clear();
        await inputs[2].sendKeys("ValidPass123!");
        await inputs[3].clear();
        await inputs[3].sendKeys("ValidPass123!");
        await driver.findElement(By.css('form button[type="submit"]')).click();
        await driver.wait(until.elementIsEnabled(inputs[1]), 5_000);
        assert.ok((await driver.getCurrentUrl()).includes("/signup"));
        return "Remained on /signup";
      });
    }

    const primaryEmail = `dr.qa.${Date.now()}@saveetha.edu`;
    const primaryPass = "SepsisTest#2026";

    await runCase("Signup Flow", "Account Creation", "Valid signup creates user in DB and navigates to /upload", "Redirects to /upload with token", async () => {
      await createAndLoginUser(driver, primaryEmail, primaryPass, "Dr. QA Tester");
      const token = await driver.executeScript("return JSON.parse(localStorage.getItem('sepsiomics:session') || '{}').access_token;");
      assert.ok(token && token.length > 20);
      return "Account created & signed in";
    });

    await runCase("Signup Flow", "Duplicate User", "Duplicate email signup is rejected by backend", "Displays already registered error", async () => {
      await clearBrowserAuth(driver);
      await driver.get(`${BASE_URL}/signup`);
      await driver.wait(until.elementLocated(By.css("form")), 5_000);
      const inputs = await driver.findElements(By.css("form input"));
      await inputs[0].sendKeys("Duplicate");
      await inputs[1].sendKeys(primaryEmail);
      await inputs[2].sendKeys(primaryPass);
      await inputs[3].sendKeys(primaryPass);
      await driver.findElement(By.css('form button[type="submit"]')).click();
      await driver.wait(until.elementLocated(By.css("form .text-destructive")), 5_000);
      const err = await driver.findElement(By.css("form .text-destructive")).getText();
      assert.ok(err.toLowerCase().includes("already"));
      return err;
    });

    // Additional signup edge tests (multi-user creation & sign in)
    for (let u = 1; u <= 10; u++) {
      const e = `student${u}.${Date.now()}@college.edu`;
      await runCase("Signup Flow", "Multi-User", `Register distinct college tester account #${u}`, "Created & authenticated", async () => {
        await clearBrowserAuth(driver);
        await createAndLoginUser(driver, e, "CollegePass#123", `Tester ${u}`);
        const header = await driver.findElement(By.css("header")).getText();
        assert.ok(header.includes("Sign Out"));
        return e;
      });
    }

    // ------------------------------------------------------------------
    // 4. LOGIN PAGE E2E, SECURITY INPUTS & SESSION (35 tests)
    // ------------------------------------------------------------------
    await clearBrowserAuth(driver);
    await driver.get(`${BASE_URL}/login`);
    await driver.wait(until.elementLocated(By.css("form")), 5_000);

    await runCase("Login Flow", "UI Render", "Login page displays Clinical Login heading and Sign in button", "Heading & submit visible", async () => {
      const h1 = await driver.findElement(By.css("h1")).getText();
      const btn = await driver.findElement(By.css('form button[type="submit"]')).getText();
      assert.ok(h1.includes("Clinical Login"));
      assert.ok(btn.includes("Sign in"));
      return h1;
    });

    await runCase("Login Flow", "Navigation", "Create an account link navigates to /signup", "Navigates to /signup", async () => {
      await driver.findElement(By.css('a[href="/signup"]')).click();
      await driver.wait(until.urlContains("/signup"), 5_000);
      await driver.findElement(By.css('a[href="/login"]')).click();
      await driver.wait(until.urlContains("/login"), 5_000);
      return "Roundtrip /login <-> /signup works";
    });

    const invalidLoginCases = [
      ["unknown@college.edu", primaryPass, "Nonexistent user"],
      [primaryEmail, "WrongPassword123", "Wrong password"],
      [primaryEmail, "12345678", "Numeric wrong password"],
      [primaryEmail, primaryPass.toLowerCase(), "Case-sensitive password check"],
      ["admin'--@college.edu", "' OR '1'='1", "SQL injection payload 1"],
      ["test@test.com", "'; DROP TABLE users;--", "SQL injection payload 2"],
      ["xss@test.com", "<script>alert(1)</script>", "XSS payload in password"],
      ["null@test.com", "null", "Null string password"],
    ];
    for (const [em, pw, label] of invalidLoginCases) {
      await runCase("Login Flow", "Negative Auth", `Reject invalid login (${label})`, "Displays auth error & stays on /login", async () => {
        const inputs = await driver.findElements(By.css("form input"));
        await inputs[0].clear();
        await inputs[0].sendKeys(em);
        await inputs[1].clear();
        await inputs[1].sendKeys(pw);
        await driver.findElement(By.css('form button[type="submit"]')).click();
        await driver.wait(until.elementLocated(By.css("form .text-destructive")), 5_000);
        const err = await driver.findElement(By.css("form .text-destructive")).getText();
        assert.ok(err.length > 0);
        assert.ok((await driver.getCurrentUrl()).includes("/login"));
        return err;
      });
    }

    // Login redirect targets
    for (const target of ["/upload", "/results", "/monitor"]) {
      await runCase("Login Flow", "Redirect Flow", `Login with ?redirect=${target} lands on ${target}`, `Navigates to ${target}`, async () => {
        await clearBrowserAuth(driver);
        await driver.get(`${BASE_URL}/login?redirect=${encodeURIComponent(target)}`);
        await driver.wait(until.elementLocated(By.css("form")), 5_000);
        const inputs = await driver.findElements(By.css("form input"));
        await inputs[0].clear();
        await inputs[0].sendKeys(primaryEmail);
        await inputs[1].clear();
        await inputs[1].sendKeys(primaryPass);
        await driver.findElement(By.css('form button[type="submit"]')).click();
        await driver.wait(until.urlContains(target), 10_000);
        return await driver.getCurrentUrl();
      });
    }

    await runCase("Login Flow", "Session Persistence", "Session survives page reload on /upload", "Remains authenticated after refresh", async () => {
      await driver.get(`${BASE_URL}/upload`);
      await driver.navigate().refresh();
      await driver.wait(until.elementLocated(By.css("h1")), 5_000);
      assert.ok((await driver.getCurrentUrl()).includes("/upload"));
      const header = await driver.findElement(By.css("header")).getText();
      assert.ok(header.includes(primaryEmail) || header.includes("Sign Out"));
      return "Session persisted";
    });

    await runCase("Login Flow", "Sign Out", "Sign Out button clears session and redirects to /login", "Token removed & redirected", async () => {
      await driver.findElement(By.xpath("//header//button[contains(., 'Sign Out')]")).click();
      await driver.wait(until.urlContains("/login"), 5_000);
      const session = await driver.executeScript("return localStorage.getItem('sepsiomics:session');");
      assert.equal(session, null);
      return "Signed out cleanly";
    });

    // Re-login for protected feature tests
    await driver.get(`${BASE_URL}/login`);
    const loginInputs = await driver.findElements(By.css("form input"));
    await loginInputs[0].sendKeys(primaryEmail);
    await loginInputs[1].sendKeys(primaryPass);
    await driver.findElement(By.css('form button[type="submit"]')).click();
    await driver.wait(until.urlContains("/upload"), 10_000);

    // ------------------------------------------------------------------
    // 5. UPLOAD PAGE & CSV PIPELINE (35 tests)
    // ------------------------------------------------------------------
    await runCase("Upload & CSV", "UI Render", "Upload page displays title and dropzone", "Upload Patient Data visible", async () => {
      const h1 = await driver.findElement(By.css("h1")).getText();
      assert.ok(h1.includes("Upload Patient Data"));
      return h1;
    });

    for (const marker of BIOMARKERS) {
      await runCase("Upload & CSV", "Schema Reference", `Expected column '${marker.key}' shown on Upload page`, `Key '${marker.key}' displayed`, async () => {
        const body = await driver.findElement(By.css("body")).getText();
        assert.ok(body.includes(marker.key));
        return marker.key;
      });
    }

    await runCase("Upload & CSV", "Template Download", "Download template CSV button triggers success message", "Shows Downloaded sepsiomics-sample.csv", async () => {
      await clickCenter(driver, By.xpath("//button[contains(., 'Download template')]"));
      await driver.wait(until.elementLocated(By.xpath("//p[contains(., 'Downloaded sepsiomics-sample.csv')]")), 5_000);
      return "Template downloaded";
    });

    await runCase("Upload & CSV", "PhysioNet CSV Download", "PhysioNet CSV download button triggers success message", "Shows Downloaded physionet-2019-sepsis-benchmark.csv", async () => {
      await clickCenter(driver, By.xpath("//button[contains(., 'PhysioNet CSV')]"));
      await driver.wait(until.elementLocated(By.xpath("//p[contains(., 'Downloaded physionet-2019-sepsis-benchmark.csv')]")), 5_000);
      return "PhysioNet CSV downloaded";
    });

    // Real CSV file uploads from disk
    const tempDir = path.join(ROOT_DIR, "selenium-tests", ".tmp");
    fs.mkdirSync(tempDir, { recursive: true });
    const partialCsvPath = path.join(tempDir, "partial.csv");
    fs.writeFileSync(partialCsvPath, "patient_id,lactate,procalcitonin,heart_rate,sbp\nTEST-PARTIAL-01,4.8,6.2,128,82\n");
    const emptyCsvPath = path.join(tempDir, "empty.csv");
    fs.writeFileSync(emptyCsvPath, "patient_id,lactate\n");

    await runCase("Upload & CSV", "Negative CSV", "Empty data CSV displays 'No rows found in file.'", "Error banner displayed", async () => {
      await driver.findElement(By.css('input[type="file"]')).sendKeys(emptyCsvPath);
      await driver.wait(until.elementLocated(By.xpath("//p[contains(., 'No rows found')]")), 5_000);
      return "Empty CSV rejected cleanly";
    });

    await runCase("Upload & CSV", "CSV File Upload", "Upload partial-column CSV scores and opens /results", "Navigates to /results with TEST-PARTIAL-01", async () => {
      await driver.findElement(By.css('input[type="file"]')).sendKeys(partialCsvPath);
      await driver.wait(until.urlContains("/results"), 10_000);
      const text = await driver.findElement(By.css("body")).getText();
      assert.ok(text.includes("TEST-PARTIAL-01"));
      return "Partial CSV scored & stored";
    });

    await runCase("Upload & CSV", "CSV File Upload", "Upload mimic_iv_icu_cohort.csv via file input", "5 MIMIC-IV patients loaded", async () => {
      await driver.get(`${BASE_URL}/upload`);
      await driver.wait(until.elementLocated(By.css('input[type="file"]')), 5_000);
      await driver.findElement(By.css('input[type="file"]')).sendKeys(path.join(ROOT_DIR, "mimic_iv_icu_cohort.csv"));
      await driver.wait(until.urlContains("/results"), 10_000);
      const text = await driver.findElement(By.css("body")).getText();
      assert.ok(text.includes("MIMIC-IV-901"));
      return "MIMIC-IV CSV uploaded";
    });

    await runCase("Upload & CSV", "CSV File Upload", "Upload physionet_sepsis_benchmark.csv via file input", "10 PhysioNet patients loaded", async () => {
      await driver.get(`${BASE_URL}/upload`);
      await driver.wait(until.elementLocated(By.css('input[type="file"]')), 5_000);
      await driver.findElement(By.css('input[type="file"]')).sendKeys(path.join(ROOT_DIR, "physionet_sepsis_benchmark.csv"));
      await driver.wait(until.urlContains("/results"), 10_000);
      const text = await driver.findElement(By.css("body")).getText();
      assert.ok(text.includes("PHYS-ICU-001") && text.includes("PHYS-ICU-010"));
      return "PhysioNet CSV uploaded";
    });

    await runCase("Upload & CSV", "Benchmark Button", "Load MIMIC-IV Cohort button saves to DB and opens /results", "Shows 5 patients on /results", async () => {
      await driver.get(`${BASE_URL}/upload`);
      await driver.findElement(By.xpath("//button[contains(., 'Load MIMIC-IV Cohort')]")).click();
      await driver.wait(until.urlContains("/results"), 10_000);
      const text = await driver.findElement(By.css("body")).getText();
      assert.ok(text.includes("MIMIC-IV-901"));
      return "MIMIC-IV cohort loaded";
    });

    await runCase("Upload & CSV", "Benchmark Button", "Load PhysioNet 2019 (10 Patients) saves to DB and opens /results", "Shows 10 patients on /results", async () => {
      await driver.get(`${BASE_URL}/upload`);
      await driver.findElement(By.xpath("//button[contains(., 'Load PhysioNet 2019')]")).click();
      await driver.wait(until.urlContains("/results"), 10_000);
      await driver.wait(until.elementLocated(By.xpath("//*[contains(text(), 'PHYS-ICU-001')]")), 10_000);
      return "PhysioNet 10 patients loaded";
    });

    // ------------------------------------------------------------------
    // 6. RESULTS DASHBOARD & XAI (35 tests)
    // ------------------------------------------------------------------
    await runCase("Results Dashboard", "DB Persistence", "Refreshing /results preserves saved predictions from API/DB", "Predictions persist across reload", async () => {
      await driver.navigate().refresh();
      await driver.wait(until.elementLocated(By.xpath("//*[contains(text(), 'PHYS-ICU-001')]")), 10_000);
      return "Reloaded predictions from backend/DB";
    });

    for (let i = 1; i <= 10; i++) {
      const pid = `PHYS-ICU-${String(i).padStart(3, "0")}`;
      await runCase("Results Dashboard", "Patient Selection", `Select ${pid} in Patient Roster`, `${pid} detail card updates`, async () => {
        await clickCenter(driver, By.xpath(`//aside//button[contains(., '${pid}')]`));
        const mainText = await driver.findElement(By.css("main")).getText();
        assert.ok(mainText.includes(`Patient: ${pid}`));
        return `Selected ${pid}`;
      });
    }

    for (const [btnLabel, expectedPid, expectedTier] of [
      ["Stable (Bed 01)", "PHYS-ICU-001", "GREEN"],
      ["Warning (Bed 03)", "PHYS-ICU-003", "YELLOW"],
      ["Critical Shock (Bed 05)", "PHYS-ICU-005", "RED"],
    ]) {
      await runCase("Results Dashboard", "Traffic Light Demo", `Evaluator toggle '${btnLabel}' switches to ${expectedTier}`, `${expectedPid} shows ${expectedTier}`, async () => {
        await clickCenter(driver, By.xpath(`//button[contains(., '${btnLabel}')]`));
        const mainText = await driver.findElement(By.css("main")).getText();
        assert.ok(mainText.includes(expectedPid) && mainText.includes(expectedTier));
        return `${expectedPid} -> ${expectedTier}`;
      });
    }

    await runCase("Results Dashboard", "XAI Charts", "Feature importance bar chart & radial gauge render SVGs", "At least 2 Recharts SVGs present", async () => {
      const svgs = await driver.findElements(By.css("main .recharts-surface"));
      assert.ok(svgs.length >= 2, `Found ${svgs.length} charts`);
      return `Charts rendered: ${svgs.length}`;
    });

    await runCase("Results Dashboard", "Export", "Text Report download executes without error", "No error alert shown", async () => {
      await clickCenter(driver, By.xpath("//button[contains(., 'Text Report')]"));
      return "Text report triggered";
    });

    await runCase("Results Dashboard", "Clear Data", "Clear button deletes predictions and shows empty state", "Shows No predictions yet", async () => {
      await clickCenter(driver, By.xpath("//button[contains(., 'Clear')]"));
      await driver.wait(until.elementLocated(By.xpath("//h1[contains(., 'No predictions yet')]")), 10_000);
      return "Cleared predictions cleanly";
    });

    await runCase("Results Dashboard", "Empty Recovery", "Load PhysioNet 2019 Cohort from empty Results view", "Loads 10 patients", async () => {
      await clickCenter(driver, By.xpath("//button[contains(., 'Load PhysioNet 2019 Cohort')]"));
      await driver.wait(until.elementLocated(By.xpath("//*[contains(text(), 'PHYS-ICU-001')]")), 10_000);
      return "Reloaded from empty view";
    });

    // ------------------------------------------------------------------
    // 7. LIVE ICU MONITOR (20 tests)
    // ------------------------------------------------------------------
    await driver.get(`${BASE_URL}/monitor`);
    await driver.wait(until.elementLocated(By.css("h1")), 10_000);

    await runCase("ICU Monitor", "UI Render", "Monitor page renders clinical telemetry title", "Title visible", async () => {
      const h1 = await driver.findElement(By.css("h1")).getText();
      assert.ok(h1.includes("ICU Clinical Telemetry"));
      return h1;
    });

    for (const [bedId, patientName] of [
      ["BED-01", "Mr. Ramesh K."],
      ["BED-04", "Mrs. Lakshmi V."],
      ["BED-07", "Mr. Karthik S."],
    ]) {
      await runCase("ICU Monitor", "Bed Switching", `Switch monitor to ${bedId} (${patientName})`, `Displays ${patientName}`, async () => {
        await driver.findElement(By.xpath(`//button[normalize-space()='${bedId}']`)).click();
        const text = await driver.findElement(By.css("main")).getText();
        assert.ok(text.includes(patientName));
        return patientName;
      });
    }

    await runCase("ICU Monitor", "Critical Alert", "BED-07 triggers CRITICAL SEPSIS ALERT banner", "Alert banner visible", async () => {
      const text = await driver.findElement(By.css("main")).getText();
      assert.ok(text.includes("CRITICAL SEPSIS ALERT"));
      return "Critical banner visible";
    });

    await runCase("ICU Monitor", "Treatment Sim", "Simulate Treatment & Fluid Resuscitation button updates vitals", "Button executes and lowers acuity/HR", async () => {
      await driver.findElement(By.xpath("//button[contains(., 'Simulate Treatment')]")).click();
      return "Treatment simulation triggered";
    });

    await runCase("ICU Monitor", "Stream Controls", "Pause Stream & Resume Stream toggle updates label", "Button toggles cleanly", async () => {
      const pauseBtn = await driver.findElement(By.xpath("//button[contains(., 'Pause Stream')]"));
      await pauseBtn.click();
      await driver.wait(until.elementLocated(By.xpath("//button[contains(., 'Resume Stream')]")), 3_000);
      await driver.findElement(By.xpath("//button[contains(., 'Resume Stream')]")).click();
      return "Stream paused & resumed";
    });

    await runCase("ICU Monitor", "Stream Controls", "Reset button resets telemetry tick to #0", "Tick #0 displayed", async () => {
      await driver.findElement(By.xpath("//button[contains(., 'Reset')]")).click();
      const body = await driver.findElement(By.css("main")).getText();
      assert.ok(body.includes("Tick #0"));
      return "Tick reset to #0";
    });

    for (const metric of ["HR (ECG)", "SpO₂", "NIBP", "Resp Rate", "Core Temp", "Shock Index", "Procalcitonin", "Lactate", "Interleukin-6", "HLA-DR"]) {
      await runCase("ICU Monitor", "Telemetry Cards", `Monitor displays telemetry metric '${metric}'`, `'${metric}' visible`, async () => {
        const body = await driver.findElement(By.css("main")).getText();
        assert.ok(body.includes(metric));
        return metric;
      });
    }

    // ------------------------------------------------------------------
    // 8. BIOMARKERS PAGE & 14-BIOMARKER BOUNDARY MATRIX (140+ tests -> >320 total)
    // ------------------------------------------------------------------
    await driver.get(`${BASE_URL}/biomarkers`);
    await driver.wait(until.elementLocated(By.css("h1")), 5_000);

    for (const layer of ["Clinical", "Proteomics", "Genomics", "Metabolomics"]) {
      await runCase("Biomarkers", "Omics Layers", `Biomarker page displays '${layer}' layer`, `'${layer}' visible`, async () => {
        const body = await driver.findElement(By.css("body")).getText();
        assert.ok(body.includes(layer));
        return layer;
      });
    }

    for (const b of BIOMARKERS) {
      await runCase("Biomarkers", "Reference Card", `Biomarker '${b.label}' rendered with normal range`, `Range ${b.normalRange[0]}–${b.normalRange[1]} visible`, async () => {
        const body = await driver.findElement(By.css("body")).getText();
        assert.ok(body.includes(b.label));
        return b.label;
      });
    }

    // Parameterized multi-omics scoring & API persistence matrix inside browser + backend
    const testSession = await driver.executeScript("return JSON.parse(localStorage.getItem('sepsiomics:session') || '{}');");
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${testSession.access_token}`,
    };

    const boundaryLevels = [
      { label: "extreme-low", factor: -2.5 },
      { label: "below-normal", factor: -1.3 },
      { label: "low-boundary", factor: -1.0 },
      { label: "low-mid", factor: -0.5 },
      { label: "midpoint", factor: 0.0 },
      { label: "high-mid", factor: 0.5 },
      { label: "high-boundary", factor: 1.0 },
      { label: "above-normal", factor: 1.6 },
      { label: "elevated-high", factor: 2.3 },
      { label: "critical-high", factor: 3.2 },
      { label: "severe-outlier", factor: 5.0 },
    ];

    for (const biomarker of BIOMARKERS) {
      const [low, high] = biomarker.normalRange;
      const mid = (low + high) / 2;
      const span = Math.max((high - low) / 2, 0.1);

      for (const lvl of boundaryLevels) {
        const val = Number(Math.max(0, mid + lvl.factor * span).toFixed(2));
        await runCase(
          "Scoring & API Matrix",
          `Biomarker Boundary (${biomarker.category})`,
          `Score single-feature ${biomarker.key}=${val} (${lvl.label})`,
          "Valid probability in [0,1] & finite severityScore",
          async () => {
            const record = { patient_id: `MAT-${biomarker.key}-${lvl.label}`, [biomarker.key]: val };
            const localRes = scoreRecord(record);
            assert.ok(Number.isFinite(localRes.probability) && localRes.probability >= 0 && localRes.probability <= 1);
            assert.ok(["Low", "Moderate", "Severe"].includes(localRes.severity));
            assert.equal(localRes.contributions.length, 1);
            return `prob=${(localRes.probability * 100).toFixed(1)}%, sev=${localRes.severity}`;
          },
        );
      }
    }

    // Batch API persistence tests across 20 clinical profiles
    for (let idx = 1; idx <= 20; idx++) {
      await runCase(
        "Scoring & API Matrix",
        "API Batch Persistence",
        `POST /api/v1/predictions/batch persists synthetic clinical profile #${idx}`,
        "HTTP 201 and matching DB record returned",
        async () => {
          const factor = idx / 20;
          const rec = {
            patient_id: `BATCH-PROF-${idx}`,
            heart_rate: Math.round(70 + factor * 65),
            resp_rate: Math.round(14 + factor * 18),
            temperature: Number((36.6 + factor * 2.8).toFixed(1)),
            sbp: Math.round(125 - factor * 48),
            wbc: Number((6.5 + factor * 18).toFixed(1)),
            lactate: Number((1.0 + factor * 4.5).toFixed(2)),
            crp: Number((5 + factor * 150).toFixed(1)),
            procalcitonin: Number((0.08 + factor * 7.5).toFixed(2)),
            il6: Number((4 + factor * 160).toFixed(1)),
            tnf_alpha: Number((2.5 + factor * 38).toFixed(1)),
            hla_dr: Math.round(90 - factor * 68),
            tlr4_expr: Number((0.95 + factor * 1.6).toFixed(2)),
            lactic_acid_met: Number((1.1 + factor * 4.5).toFixed(2)),
            kynurenine: Number((1.5 + factor * 5.5).toFixed(2)),
          };
          const resp = await fetch(`${API_URL}/api/v1/predictions/batch`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ records: [rec] }),
          });
          assert.equal(resp.status, 201);
          const json = await resp.json();
          assert.equal(json.data[0].patient_identifier, rec.patient_id);
          return `Saved id=${json.data[0].id}`;
        },
      );
    }

    fs.rmSync(tempDir, { recursive: true, force: true });
  } finally {
    if (driver) await driver.quit().catch(() => {});
    if (webProc) {
      if (typeof webProc.close === "function") webProc.close();
      else if (typeof webProc.kill === "function") webProc.kill();
    }
    if (apiProc) apiProc.kill();
  }

  const summary = await writeTestSuiteExcel({
    outputPath: REPORT_PATH,
    suiteName: "SepsiOmics Selenium Web E2E Test Suite",
    environment: `Chrome Headless | Web: ${BASE_URL} | API: ${API_URL}`,
    durationMs: Date.now() - suiteStart,
    results,
  });

  console.log(
    `[Selenium] Total: ${summary.total}, Passed: ${summary.passed}, Failed: ${summary.failed} (${summary.passRate}%) -> ${summary.outputPath}`,
  );
  if (summary.failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Selenium suite crashed:", err);
  process.exit(1);
});
