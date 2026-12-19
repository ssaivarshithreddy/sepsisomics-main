import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";

function styleHeaderRow(row, fillColor = "FF0284C7") {
  row.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fillColor } };
  row.alignment = { vertical: "middle", horizontal: "left" };
  row.height = 24;
}

function autoFitColumns(worksheet, minWidth = 12, maxWidth = 55) {
  worksheet.columns.forEach((col) => {
    let maxLen = minWidth;
    col.eachCell({ includeEmpty: true }, (cell) => {
      const len = String(cell.value ?? "").length + 2;
      if (len > maxLen) maxLen = len;
    });
    col.width = Math.min(maxLen, maxWidth);
  });
}

export async function writeTestSuiteExcel({
  outputPath,
  suiteName,
  environment,
  durationMs,
  results,
}) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "SepsiOmics QA Automation";
  workbook.created = new Date();

  const total = results.length;
  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = total - passed;
  const passRate = total ? ((passed / total) * 100).toFixed(2) : "0.00";

  // Sheet 1: Summary
  const summarySheet = workbook.addWorksheet("Summary");
  summarySheet.addRow([`${suiteName} — Execution Summary`]).font = { bold: true, size: 15 };
  summarySheet.addRow([]);

  const metaHeader = summarySheet.addRow(["Metric", "Value"]);
  styleHeaderRow(metaHeader);
  summarySheet.addRow(["Suite Name", suiteName]);
  summarySheet.addRow(["Generated At", new Date().toISOString()]);
  summarySheet.addRow(["Environment", environment]);
  summarySheet.addRow(["Total Test Cases", total]);
  summarySheet.addRow(["Passed", passed]);
  summarySheet.addRow(["Failed", failed]);
  summarySheet.addRow(["Pass Rate (%)", `${passRate}%`]);
  summarySheet.addRow(["Total Duration (s)", (durationMs / 1000).toFixed(2)]);
  summarySheet.addRow([]);

  const modHeader = summarySheet.addRow(["Module", "Total", "Passed", "Failed", "Pass Rate (%)"]);
  styleHeaderRow(modHeader, "FF0F172A");

  const byModule = new Map();
  for (const r of results) {
    const entry = byModule.get(r.module) || { total: 0, passed: 0, failed: 0 };
    entry.total += 1;
    if (r.status === "PASS") entry.passed += 1;
    else entry.failed += 1;
    byModule.set(r.module, entry);
  }
  for (const [mod, stats] of byModule.entries()) {
    const rate = ((stats.passed / stats.total) * 100).toFixed(2);
    summarySheet.addRow([mod, stats.total, stats.passed, stats.failed, `${rate}%`]);
  }
  autoFitColumns(summarySheet);

  // Sheet 2: Test Details
  const detailsSheet = workbook.addWorksheet("Test Details");
  const detailsHeader = detailsSheet.addRow([
    "Test ID",
    "Module",
    "Category",
    "Test Case Name",
    "Expected Result",
    "Actual Result",
    "Status",
    "Duration (ms)",
    "Notes",
  ]);
  styleHeaderRow(detailsHeader);

  for (const r of results) {
    const row = detailsSheet.addRow([
      r.id,
      r.module,
      r.category,
      r.name,
      r.expected,
      r.actual,
      r.status,
      r.durationMs,
      r.notes || "",
    ]);
    const statusCell = row.getCell(7);
    statusCell.font = {
      bold: true,
      color: { argb: r.status === "PASS" ? "FF15803D" : "FFB91C1C" },
    };
    statusCell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: r.status === "PASS" ? "FFDCFCE7" : "FFFEE2E2" },
    };
  }
  detailsSheet.views = [{ state: "frozen", ySplit: 1 }];
  autoFitColumns(detailsSheet);

  await workbook.xlsx.writeFile(outputPath);
  return { total, passed, failed, passRate, outputPath };
}
