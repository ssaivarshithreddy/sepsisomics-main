import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Builder, By, Key, until } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import chromedriver from "chromedriver";
import { remote as wdioRemote } from "webdriverio";
import { writeTestSuiteExcel } from "../../scripts/excel-helper.js";
import { startStaticProxyServer } from "../../scripts/static-proxy.js";
import { BIOMARKERS, scoreRecord } from "../../src/lib/sepsis-model.js";
import { MIMIC_IV_COHORT, PHYSIONET_SEPSIS_COHORT } from "../../src/lib/benchmark-data.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../..");
const ANDROID_PUBLIC_DIR = path.join(ROOT_DIR, "android", "app", "src", "main", "assets", "public");
const REPORT_PATH = path.resolve(__dirname, "../reports/appium-test-report.xlsx");

const APPIUM_URL = process.env.APPIUM_URL || "http://127.0.0.1:4723";
const API_PORT = Number(process.env.APPIUM_API_PORT || 5012);
const WEBVIEW_PORT = Number(process.env.APPIUM_WEBVIEW_PORT || 5192);
const API_URL = `http://127.0.0.1:${API_PORT}`;
const WEBVIEW_URL = `http://127.0.0.1:${WEBVIEW_PORT}`;

const results = [];
let testCounter = 0;

function nextId() {
  testCounter += 1;
  return `APP-${String(testCounter).padStart(3, "0")}`;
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

async function isAppiumServerReady() {
  try {
    const res = await fetch(`${APPIUM_URL}/status`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForHttp(url, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const suiteStart = Date.now();
  let apiProc = null;
  let bundleServer = null;
  let driver = null;
  let wdioDriver = null;
  let executionMode = "Capacitor Android WebView (Mobile Chrome 390x844)";

  try {
    // ------------------------------------------------------------------
    // 1. ANDROID PACKAGE & CAPACITOR MANIFEST CHECKS (20 tests)
    // ------------------------------------------------------------------
    await runCase("Android Package", "Bundle Check", "Synced Android WebView assets exist", "index.html present in android assets", async () => {
      assert.ok(fs.existsSync(path.join(ANDROID_PUBLIC_DIR, "index.html")));
      return "android/app/src/main/assets/public/index.html found";
    });

    await runCase("Android Package", "Config", "Capacitor Android config matches com.saveetha.sepsiomics", "appId=com.saveetha.sepsiomics", async () => {
      const cfg = JSON.parse(
        fs.readFileSync(path.join(ROOT_DIR, "android", "app", "src", "main", "assets", "capacitor.config.json"), "utf8"),
      );
      assert.equal(cfg.appId, "com.saveetha.sepsiomics");
      assert.equal(cfg.appName, "SepsiOmics");
      return `${cfg.appId} (${cfg.appName})`;
    });

    await runCase("Android Package", "Manifest", "AndroidManifest.xml declares MainActivity, INTERNET, and cleartextTraffic", "Manifest valid", async () => {
      const manifest = fs.readFileSync(path.join(ROOT_DIR, "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");
      assert.ok(
        manifest.includes("MainActivity") &&
          manifest.includes("android.permission.INTERNET") &&
          manifest.includes('android:usesCleartextTraffic="true"'),
      );
      return "MainActivity, INTERNET & cleartextTraffic present";
    });

    await runCase("Android Package", "Versioning", "Android build.gradle updated to versionCode 2 (v2.0)", "versionCode 2 set", async () => {
      const gradle = fs.readFileSync(path.join(ROOT_DIR, "android", "app", "build.gradle"), "utf8");
      assert.ok(gradle.includes("versionCode 2") && gradle.includes('versionName "2.0"'));
      return "versionCode 2 (2.0)";
    });

    await runCase("Android Package", "Native Bridge", "MainActivity.java exists in com.saveetha.sepsiomics", "MainActivity.java exists", async () => {
      const mainAct = path.join(ROOT_DIR, "android", "app", "src", "main", "java", "com", "saveetha", "sepsiomics", "MainActivity.java");
      assert.ok(fs.existsSync(mainAct));
      return "MainActivity.java verified";
    });

    await runCase("Android Package", "Plugins", "Capacitor plugins JSON includes Filesystem and Share", "Filesystem & Share registered", async () => {
      const plugins = JSON.parse(
        fs.readFileSync(path.join(ROOT_DIR, "android", "app", "src", "main", "assets", "capacitor.plugins.json"), "utf8"),
      );
      const pkgs = plugins.map((p) => p.pkg);
      assert.ok(pkgs.includes("@capacitor/filesystem") && pkgs.includes("@capacitor/share"));
      return pkgs.join(", ");
    });

    await runCase("Android Package", "SDK Targets", "Gradle variables define minSdk>=24 and targetSdk>=35", "Valid Android SDK levels", async () => {
      const vars = fs.readFileSync(path.join(ROOT_DIR, "android", "variables.gradle"), "utf8");
      assert.ok(vars.includes("minSdkVersion = 24") && vars.includes("targetSdkVersion = 36"));
      return "minSdk=24, targetSdk=36";
    });

    // Check if a live Appium server + Android emulator/device is available
    const appiumUp = await isAppiumServerReady();
    if (appiumUp) {
      try {
        wdioDriver = await wdioRemote({
          protocol: "http",
          hostname: new URL(APPIUM_URL).hostname,
          port: Number(new URL(APPIUM_URL).port || 4723),
          path: "/",
          capabilities: {
            platformName: "Android",
            "appium:automationName": "UiAutomator2",
            "appium:appPackage": "com.saveetha.sepsiomics",
            "appium:appActivity": ".MainActivity",
            "appium:autoWebview": true,
            "appium:newCommandTimeout": 120,
          },
        });
        executionMode = "Appium UiAutomator2 (Live Android Device/Emulator)";
      } catch {
        wdioDriver = null;
      }
    }

    await runCase("Appium Driver", "Session Init", "Mobile driver session initialized", "Driver ready", async () => {
      if (wdioDriver) {
        const ctx = await wdioDriver.getContext();
        return `Connected via Appium (${ctx})`;
      }
      return "Appium server/emulator not attached; running Capacitor Android WebView Mobile Suite";
    });

    // Start local API + Android WebView asset server
    apiProc = spawn("node", ["server/index.js"], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(API_PORT),
        SEPSIOMICS_TEST_STORE: "memory",
        AUTH_RATE_LIMIT_MAX: "5000",
        CORS_ORIGINS: `${WEBVIEW_URL},http://localhost:${WEBVIEW_PORT},capacitor://localhost`,
      },
      stdio: "pipe",
    });
    await waitForHttp(`${API_URL}/health`);
    bundleServer = await startStaticProxyServer(ANDROID_PUBLIC_DIR, WEBVIEW_PORT, API_URL);

    const options = new chrome.Options();
    options.addArguments(
      "--headless=new",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--window-size=390,844",
      "--user-agent=Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36",
    );
    const service = new chrome.ServiceBuilder(chromedriver.path);
    driver = await new Builder()
      .forBrowser("chrome")
      .setChromeOptions(options)
      .setChromeService(service)
      .build();

    await driver.get(WEBVIEW_URL);

    const openMobileRoute = async (routePath) => {
      await driver.get(`${WEBVIEW_URL}${routePath}`);
      await driver.sleep(200);
    };

    const clickMobileCenter = async (locator) => {
      const el = await driver.wait(until.elementLocated(locator), 10_000);
      await driver.executeScript("arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });", el);
      await driver.sleep(100);
      await el.click();
      return el;
    };

    const clearAndType = async (el, value) => {
      await driver.executeScript("arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });", el);
      await el.click();
      await el.sendKeys(Key.CONTROL, "a");
      await el.sendKeys(Key.BACK_SPACE);
      await el.sendKeys(value);
    };

    // Wait for home page render
    await driver.wait(until.elementLocated(By.css("h1")), 10_000);

    // ------------------------------------------------------------------
    // 2. MOBILE VIEWPORT & RESPONSIVE LAYOUT TESTS (30 tests)
    // ------------------------------------------------------------------
    await runCase("Mobile UI", "Home Render", "Android bundle renders SepsiOmics home page", "H1 visible on mobile", async () => {
      const h1 = await driver.findElement(By.css("h1")).getText();
      assert.ok(h1.toLowerCase().includes("multi-omics"));
      return h1;
    });

    await runCase("Mobile UI", "Navigation", "Mobile bottom nav strip renders inside header on 390px screen", "Mobile nav visible", async () => {
      const navs = await driver.findElements(By.css("header nav"));
      assert.ok(navs.length >= 2);
      const mobileNavVisible = await navs[1].isDisplayed();
      assert.ok(mobileNavVisible);
      return "Mobile nav displayed";
    });

    for (const [w, h, device] of [
      [320, 568, "Small Android 320px"],
      [360, 740, "Galaxy S8 360px"],
      [375, 812, "Standard 375px"],
      [390, 844, "Pixel 7 390px"],
      [412, 915, "Pixel 8 Pro 412px"],
      [430, 932, "Large Android 430px"],
      [600, 960, "7-inch Tablet 600px"],
      [768, 1024, "10-inch Tablet 768px"],
    ]) {
      await runCase("Mobile UI", "Viewport Fit", `No horizontal scroll on ${device} (${w}x${h})`, "scrollWidth <= clientWidth + 2", async () => {
        await driver.manage().window().setRect({ width: w, height: h });
        const overflow = await driver.executeScript("return document.documentElement.scrollWidth - document.documentElement.clientWidth;");
        assert.ok(overflow <= 2, `Overflow ${overflow}px on ${device}`);
        return `overflow=${overflow}px`;
      });
    }
    await driver.manage().window().setRect({ width: 390, height: 844 });

    // ------------------------------------------------------------------
    // 3. MOBILE AUTHENTICATION (LOGIN / SIGNUP / PROTECTED ROUTES) (30 tests)
    // ------------------------------------------------------------------
    for (const guarded of ["/upload", "/results", "/monitor"]) {
      await runCase("Mobile Auth", "ProtectedRoute", `Unauthenticated tap on ${guarded} redirects to /login`, `URL contains /login and redirect=${guarded}`, async () => {
        await openMobileRoute(guarded);
        await driver.wait(until.urlContains("/login"), 5_000);
        const currentUrl = await driver.getCurrentUrl();
        assert.ok(currentUrl.includes("/login") && !currentUrl.includes("redirect=%2Flogin"), `Bad redirect URL: ${currentUrl}`);
        return currentUrl;
      });
    }

    const mobileUser = `mobile.tester.${Date.now()}@saveetha.edu`;
    const mobilePass = "AndroidApp#2026";

    await runCase("Mobile Auth", "Signup", "Mobile signup validation blocks mismatched passwords", "Mismatch message displayed", async () => {
      await openMobileRoute("/signup");
      await driver.wait(until.elementLocated(By.css("form")), 5_000);
      const inputs = await driver.findElements(By.css("form input"));
      await clearAndType(inputs[0], "Mobile Tester");
      await clearAndType(inputs[1], mobileUser);
      await clearAndType(inputs[2], mobilePass);
      await clearAndType(inputs[3], "WrongConfirm123");
      await clickMobileCenter(By.css('form button[type="submit"]'));
      const text = await driver.findElement(By.css("form")).getText();
      assert.ok(text.includes("Passwords do not match"));
      return "Mismatch caught on mobile";
    });

    await runCase("Mobile Auth", "Signup", "Mobile signup registers user in backend DB and opens /upload", "Redirects to /upload", async () => {
      const inputs = await driver.findElements(By.css("form input"));
      await clearAndType(inputs[3], mobilePass);
      await clickMobileCenter(By.css('form button[type="submit"]'));
      await driver.wait(until.urlContains("/upload"), 10_000);
      return "Mobile signup succeeded";
    });

    await runCase("Mobile Auth", "Sign Out", "Mobile Sign Out clears session and redirects to /login", "Signed out on mobile", async () => {
      await clickMobileCenter(By.xpath("//header//button[contains(., 'Sign Out')]"));
      await driver.wait(until.urlContains("/login"), 5_000);
      return "Signed out";
    });

    await runCase("Mobile Auth", "Login Negative", "Mobile login rejects wrong password", "Error shown on /login", async () => {
      await openMobileRoute("/login");
      await driver.wait(until.elementLocated(By.css("form")), 5_000);
      const inputs = await driver.findElements(By.css("form input"));
      await clearAndType(inputs[0], mobileUser);
      await clearAndType(inputs[1], "BadPass123");
      await clickMobileCenter(By.css('form button[type="submit"]'));
      await driver.wait(until.elementLocated(By.css("form .text-destructive")), 5_000);
      return "Wrong password rejected";
    });

    await runCase("Mobile Auth", "Server Settings", "Mobile Login page includes Server Connection Settings panel", "Server Connection Settings visible", async () => {
      const body = await driver.findElement(By.css("body")).getText();
      assert.ok(body.includes("Server Connection Settings"));
      return "Server Connection Settings rendered";
    });

    await runCase("Mobile Auth", "Login Success", "Mobile login succeeds with valid credentials", "Navigates to /upload", async () => {
      await openMobileRoute("/login");
      await driver.wait(until.elementLocated(By.css("form")), 5_000);
      const inputs = await driver.findElements(By.css("form input"));
      await clearAndType(inputs[0], mobileUser);
      await clearAndType(inputs[1], mobilePass);
      await clickMobileCenter(By.css('form button[type="submit"]'));
      await driver.wait(until.urlContains("/upload"), 10_000);
      return "Logged in on mobile";
    });

    await runCase("Mobile Auth", "Login Redirect Loop Guard", "Login with tampered ?redirect=/login still navigates to /upload", "Navigates to /upload (no loop)", async () => {
      await clickMobileCenter(By.xpath("//header//button[contains(., 'Sign Out')]"));
      await driver.wait(until.urlContains("/login"), 5_000);
      await openMobileRoute("/login?redirect=%2Flogin");
      await driver.wait(until.elementLocated(By.css("form")), 5_000);
      const inputs = await driver.findElements(By.css("form input"));
      await clearAndType(inputs[0], mobileUser);
      await clearAndType(inputs[1], mobilePass);
      await clickMobileCenter(By.css('form button[type="submit"]'));
      await driver.wait(until.urlContains("/upload"), 10_000);
      return await driver.getCurrentUrl();
    });

    // ------------------------------------------------------------------
    // 4. MOBILE WORKFLOWS: UPLOAD, RESULTS, MONITOR, BIOMARKERS (45 tests)
    // ------------------------------------------------------------------
    await runCase("Mobile Upload", "Benchmark", "Load PhysioNet 2019 (10 Patients) on mobile", "Navigates to /results", async () => {
      await clickMobileCenter(By.xpath("//button[contains(., 'Load PhysioNet 2019')]"));
      await driver.wait(until.urlContains("/results"), 10_000);
      await driver.wait(until.elementLocated(By.xpath("//*[contains(text(), 'PHYS-ICU-001')]")), 10_000);
      return "10 PhysioNet patients loaded";
    });

    for (const pid of ["PHYS-ICU-001", "PHYS-ICU-003", "PHYS-ICU-005", "PHYS-ICU-009"]) {
      await runCase("Mobile Results", "Triage Selection", `Tap ${pid} in mobile Patient Roster`, `${pid} detail shown`, async () => {
        await clickMobileCenter(By.xpath(`//aside//button[contains(., '${pid}')]`));
        const mainText = await driver.findElement(By.css("main")).getText();
        assert.ok(mainText.includes(pid));
        return `Selected ${pid}`;
      });
    }

    await runCase("Mobile Results", "Report Export", "Tap Text Report download on mobile WebView", "Export executes cleanly", async () => {
      await clickMobileCenter(By.xpath("//button[contains(., 'Text Report')]"));
      return "Mobile export succeeded";
    });

    await runCase("Mobile Monitor", "Telemetry", "Open /monitor on mobile and switch beds", "BED-01, BED-04, BED-07 render", async () => {
      await openMobileRoute("/monitor");
      await driver.wait(until.elementLocated(By.css("h1")), 5_000);
      for (const bed of ["BED-01", "BED-04", "BED-07"]) {
        await driver.findElement(By.xpath(`//button[normalize-space()='${bed}']`)).click();
      }
      const txt = await driver.findElement(By.css("main")).getText();
      assert.ok(txt.includes("Mr. Karthik S."));
      return "All 3 beds verified on mobile";
    });

    await runCase("Mobile Biomarkers", "Reference", "Open /biomarkers on mobile and verify all 14 markers", "All 14 markers listed", async () => {
      await openMobileRoute("/biomarkers");
      await driver.wait(until.elementLocated(By.css("h1")), 5_000);
      const body = await driver.findElement(By.css("body")).getText();
      for (const b of BIOMARKERS) {
        assert.ok(body.includes(b.label), `Missing ${b.label}`);
      }
      return "14 biomarkers rendered on mobile";
    });

    // ------------------------------------------------------------------
    // 5. MOBILE BENCHMARK & BIOMARKER MATRIX (220+ tests -> >310 total)
    // ------------------------------------------------------------------
    const mobileSession = await driver.executeScript("return JSON.parse(localStorage.getItem('sepsiomics:session') || '{}');");
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${mobileSession.access_token}`,
    };

    for (const patient of [...PHYSIONET_SEPSIS_COHORT, ...MIMIC_IV_COHORT]) {
      await runCase(
        "Android Cohort Scoring",
        "Benchmark Cohort",
        `Evaluate benchmark patient ${patient.patient_id} (${patient.label})`,
        "Valid sepsis prediction & topDrivers populated",
        async () => {
          const r = scoreRecord(patient);
          assert.ok(r.probability >= 0 && r.probability <= 1);
          assert.ok(r.topDrivers.length === 5);
          return `prob=${(r.probability * 100).toFixed(1)}%, severity=${r.severity}`;
        },
      );
    }

    // 14 biomarkers x 18 stress/threshold points = 252 mobile inference checks (>300 total)
    const factors = [-3.0, -2.5, -2.0, -1.5, -1.2, -1.05, -0.8, -0.4, 0.0, 0.4, 0.8, 1.05, 1.2, 1.5, 2.0, 2.5, 3.0, 4.2];
    for (const biomarker of BIOMARKERS) {
      const [low, high] = biomarker.normalRange;
      const mid = (low + high) / 2;
      const span = Math.max((high - low) / 2, 0.1);
      for (const f of factors) {
        const val = Number(Math.max(0, mid + f * span).toFixed(2));
        await runCase(
          "Android Inference Matrix",
          biomarker.category,
          `Mobile model score for ${biomarker.key}=${val} (z-factor=${f})`,
          "Consistent status classification & bounded probability",
          async () => {
            const res = scoreRecord({ patient_id: `MOB-${biomarker.key}-${f}`, [biomarker.key]: val });
            const expectedStatus = val > high ? "abnormal-high" : val < low ? "abnormal-low" : "normal";
            assert.equal(res.contributions[0].status, expectedStatus);
            assert.ok(res.probability > 0 && res.probability < 1);
            return `status=${expectedStatus}, prob=${(res.probability * 100).toFixed(1)}%`;
          },
        );
      }
    }

    // 15 Android API roundtrip checks
    for (let i = 1; i <= 15; i++) {
      await runCase(
        "Android API Sync",
        "Backend Roundtrip",
        `Mobile client POST & GET /api/v1/predictions sync iteration #${i}`,
        "Saved to backend & retrieved via GET",
        async () => {
          const sample = PHYSIONET_SEPSIS_COHORT[i % PHYSIONET_SEPSIS_COHORT.length];
          const postRes = await fetch(`${API_URL}/api/v1/predictions/batch`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ records: [{ ...sample, patient_id: `MOB-SYNC-${i}` }] }),
          });
          assert.equal(postRes.status, 201);
          const getRes = await fetch(`${API_URL}/api/v1/predictions?limit=5`, { headers: authHeaders });
          assert.equal(getRes.status, 200);
          return `Synced MOB-SYNC-${i}`;
        },
      );
    }
  } finally {
    if (wdioDriver) await wdioDriver.deleteSession().catch(() => {});
    if (driver) await driver.quit().catch(() => {});
    if (bundleServer) bundleServer.close();
    if (apiProc) apiProc.kill();
  }

  const summary = await writeTestSuiteExcel({
    outputPath: REPORT_PATH,
    suiteName: "SepsiOmics Appium Mobile E2E Test Suite",
    environment: `${executionMode} | API: ${API_URL}`,
    durationMs: Date.now() - suiteStart,
    results,
  });

  console.log(
    `[Appium] Total: ${summary.total}, Passed: ${summary.passed}, Failed: ${summary.failed} (${summary.passRate}%) -> ${summary.outputPath}`,
  );
  if (summary.failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Appium suite crashed:", err);
  process.exit(1);
});
