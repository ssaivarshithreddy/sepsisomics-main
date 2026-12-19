import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const REPORT_PATH = path.resolve(__dirname, "reports", "load-test-report.xlsx");

const VUS = Number(process.env.LOAD_VUS || 100);
const DURATION_SECONDS = Number(process.env.LOAD_DURATION_SECONDS || 60);
const API_PORT = Number(process.env.LOAD_API_PORT || 5013);
const API_URL = process.env.LOAD_API_URL || `http://127.0.0.1:${API_PORT}`;

async function waitForHttp(url, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  let apiProc = null;
  const latencies = [];
  const perEndpoint = new Map();
  const perSecond = new Map();
  let totalRequests = 0;
  let successRequests = 0;
  let failedRequests = 0;

  try {
    if (!process.env.LOAD_API_URL) {
      apiProc = spawn("node", ["server/index.js"], {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          PORT: String(API_PORT),
          SEPSIOMICS_TEST_STORE: "memory",
          AUTH_RATE_LIMIT_MAX: "100000",
          API_RATE_LIMIT_MAX: "500000",
        },
        stdio: "pipe",
      });
      await waitForHttp(`${API_URL}/health`);
    }

    // Create 1 load-test user session for authenticated baseline requests
    const email = `load.tester.${Date.now()}@saveetha.edu`;
    const signupRes = await fetch(`${API_URL}/api/v1/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "LoadTestPassword#1", full_name: "Load Tester" }),
    }).then((r) => r.json());

    const token = signupRes?.data?.access_token;
    if (!token) {
      throw new Error("Could not obtain auth token for load test.");
    }

    const targets = [
      { name: "GET /health", method: "GET", path: "/health", headers: {} },
      { name: "GET /api/v1/auth/me", method: "GET", path: "/api/v1/auth/me", headers: { Authorization: `Bearer ${token}` } },
      { name: "GET /api/v1/predictions", method: "GET", path: "/api/v1/predictions?limit=20", headers: { Authorization: `Bearer ${token}` } },
      {
        name: "POST /api/v1/predictions/batch",
        method: "POST",
        path: "/api/v1/predictions/batch",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          records: [
            {
              patient_id: "LOAD-PAT-01",
              heart_rate: 108,
              resp_rate: 23,
              temperature: 38.4,
              sbp: 98,
              wbc: 15.2,
              lactate: 2.5,
              crp: 72,
              procalcitonin: 1.4,
              il6: 54,
            },
          ],
        }),
      },
    ];

    console.log(`[Load Test] Starting ${VUS} virtual users for ${DURATION_SECONDS}s against ${API_URL}...`);
    const testStart = Date.now();
    const endTime = testStart + DURATION_SECONDS * 1000;

    const recordMetric = (targetName, ok, ms, secBucket) => {
      totalRequests += 1;
      if (ok) successRequests += 1;
      else failedRequests += 1;
      latencies.push(ms);

      const ep = perEndpoint.get(targetName) || { total: 0, ok: 0, fail: 0, latencies: [] };
      ep.total += 1;
      if (ok) ep.ok += 1;
      else ep.fail += 1;
      ep.latencies.push(ms);
      perEndpoint.set(targetName, ep);

      const sb = perSecond.get(secBucket) || { count: 0, sumMs: 0, errors: 0 };
      sb.count += 1;
      sb.sumMs += ms;
      if (!ok) sb.errors += 1;
      perSecond.set(secBucket, sb);
    };

    const runVirtualUser = async (vuIndex) => {
      let step = vuIndex;
      while (Date.now() < endTime) {
        const target = targets[step % targets.length];
        step += 1;
        const reqStart = performance.now();
        try {
          const res = await fetch(`${API_URL}${target.path}`, {
            method: target.method,
            headers: target.headers,
            body: target.body,
          });
          await res.arrayBuffer();
          const elapsed = performance.now() - reqStart;
          const bucket = Math.min(DURATION_SECONDS, Math.max(1, Math.ceil((Date.now() - testStart) / 1000)));
          recordMetric(target.name, res.ok, elapsed, bucket);
        } catch {
          const elapsed = performance.now() - reqStart;
          const bucket = Math.min(DURATION_SECONDS, Math.max(1, Math.ceil((Date.now() - testStart) / 1000)));
          recordMetric(target.name, false, elapsed, bucket);
        }
        // Short pacing so 100 concurrent VUs sustain steady baseline throughput without socket exhaustion
        await new Promise((r) => setTimeout(r, 25));
      }
    };

    await Promise.all(Array.from({ length: VUS }, (_, i) => runVirtualUser(i)));

    const totalDurationSec = (Date.now() - testStart) / 1000;
    latencies.sort((a, b) => a - b);

    const minMs = latencies[0] || 0;
    const maxMs = latencies[latencies.length - 1] || 0;
    const avgMs = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
    const p95Ms = percentile(latencies, 95);
    const rps = totalRequests / totalDurationSec;
    const errorRate = totalRequests ? (failedRequests / totalRequests) * 100 : 0;

    // Write Excel report
    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    const wb = new ExcelJS.Workbook();
    wb.creator = "SepsiOmics Load Test Runner";
    wb.created = new Date();

    const styleHeader = (row) => {
      row.font = { bold: true, color: { argb: "FFFFFFFF" } };
      row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0284C7" } };
      row.height = 22;
    };
    const fitCols = (ws) => {
      ws.columns.forEach((col) => {
        let max = 14;
        col.eachCell({ includeEmpty: true }, (c) => {
          max = Math.max(max, Math.min(50, String(c.value ?? "").length + 3));
        });
        col.width = max;
      });
    };

    const s1 = wb.addWorksheet("Summary");
    s1.addRow(["SepsiOmics Baseline / Load Test Summary"]).font = { bold: true, size: 15 };
    s1.addRow([]);
    styleHeader(s1.addRow(["Metric", "Value"]));
    s1.addRow(["Virtual Users (Concurrent)", VUS]);
    s1.addRow(["Target Duration (s)", DURATION_SECONDS]);
    s1.addRow(["Actual Duration (s)", totalDurationSec.toFixed(2)]);
    s1.addRow(["Total Requests", totalRequests]);
    s1.addRow(["Successful Requests", successRequests]);
    s1.addRow(["Failed Requests", failedRequests]);
    s1.addRow(["Error Rate (%)", `${errorRate.toFixed(2)}%`]);
    s1.addRow(["Requests Per Second (RPS)", rps.toFixed(2)]);
    s1.addRow(["Min Response Time (ms)", minMs.toFixed(2)]);
    s1.addRow(["Average Response Time (ms)", avgMs.toFixed(2)]);
    s1.addRow(["P95 Response Time (ms)", p95Ms.toFixed(2)]);
    s1.addRow(["Max Response Time (ms)", maxMs.toFixed(2)]);
    s1.addRow(["Status", errorRate <= 1 ? "PASS" : "FAIL"]);
    fitCols(s1);

    const s2 = wb.addWorksheet("Endpoint Breakdown");
    styleHeader(s2.addRow(["Endpoint", "Requests", "Success", "Failed", "Min (ms)", "Avg (ms)", "P95 (ms)", "Max (ms)"]));
    for (const [name, ep] of perEndpoint.entries()) {
      ep.latencies.sort((a, b) => a - b);
      const epAvg = ep.latencies.reduce((a, b) => a + b, 0) / ep.latencies.length;
      s2.addRow([
        name,
        ep.total,
        ep.ok,
        ep.fail,
        ep.latencies[0].toFixed(2),
        epAvg.toFixed(2),
        percentile(ep.latencies, 95).toFixed(2),
        ep.latencies[ep.latencies.length - 1].toFixed(2),
      ]);
    }
    fitCols(s2);

    const s3 = wb.addWorksheet("Per-Second Throughput");
    styleHeader(s3.addRow(["Second", "Requests (RPS)", "Avg Response Time (ms)", "Errors"]));
    for (let s = 1; s <= DURATION_SECONDS; s++) {
      const b = perSecond.get(s) || { count: 0, sumMs: 0, errors: 0 };
      s3.addRow([s, b.count, b.count ? (b.sumMs / b.count).toFixed(2) : "0.00", b.errors]);
    }
    fitCols(s3);

    await wb.xlsx.writeFile(REPORT_PATH);

    console.log(
      `[Load Test] VUs=${VUS} | Duration=${totalDurationSec.toFixed(1)}s | Total=${totalRequests} | RPS=${rps.toFixed(1)} req/sec | Avg=${avgMs.toFixed(1)}ms | Min=${minMs.toFixed(1)}ms | Max=${maxMs.toFixed(1)}ms | Errors=${failedRequests}`,
    );

    if (errorRate > 1) {
      process.exitCode = 1;
    }
  } finally {
    if (apiProc) apiProc.kill();
  }
}

main().catch((err) => {
  console.error("Load test failed:", err);
  process.exit(1);
});
