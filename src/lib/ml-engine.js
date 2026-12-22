// Real-time ML inference + exact linear SHAP explainability + Baseline vs. ML comparison.
// Works identically in Node.js (Express server), Vite browser bundle, and Capacitor Android offline mode.

import { BIOMARKERS, scoreRecord } from "./sepsis-model.js";
import { ML_MODEL_ARTIFACT } from "./ml-model-artifact.js";

function parseNumeric(val) {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function sigmoid(z) {
  if (z >= 0) {
    const ez = Math.exp(-z);
    return 1 / (1 + ez);
  }
  const ez = Math.exp(z);
  return ez / (1 + ez);
}

export function getModelInfo() {
  return {
    modelVersion: ML_MODEL_ARTIFACT.modelVersion,
    algorithm: ML_MODEL_ARTIFACT.algorithm,
    trainedAt: ML_MODEL_ARTIFACT.trainedAt,
    datasetSource: ML_MODEL_ARTIFACT.datasetSource,
    isSyntheticDefault: ML_MODEL_ARTIFACT.isSyntheticDefault,
    sampleCounts: ML_MODEL_ARTIFACT.sampleCounts,
    hyperparameters: ML_MODEL_ARTIFACT.hyperparameters,
    expectedBaseValue: ML_MODEL_ARTIFACT.expectedBaseValue,
    metrics: ML_MODEL_ARTIFACT.metrics,
    globalShap: ML_MODEL_ARTIFACT.globalShap,
  };
}

export function predictWithML(record) {
  const { scaler, weights, bias, expectedBaseValue, modelVersion, algorithm } = ML_MODEL_ARTIFACT;
  const contributions = [];
  let logit = bias;
  let missingCount = 0;

  for (const biomarker of BIOMARKERS) {
    const raw = parseNumeric(record[biomarker.key]);
    if (raw === null) {
      missingCount++;
      continue;
    }

    const mean = scaler.means[biomarker.key] ?? 0;
    const std = scaler.stds[biomarker.key] ?? 1;
    const zScore = clamp((raw - mean) / Math.max(std, 1e-4), -5, 5);
    const weight = weights[biomarker.key] ?? 0;
    // For standardized logistic regression, phi_j = w_j * z_j is the exact linear SHAP value in log-odds space.
    const shapValue = weight * zScore;
    logit += shapValue;

    const [low, high] = biomarker.normalRange;
    let status = "normal";
    if (raw > high) status = "abnormal-high";
    else if (raw < low) status = "abnormal-low";

    contributions.push({
      key: biomarker.key,
      label: biomarker.label,
      category: biomarker.category,
      value: raw,
      zScore: Number(zScore.toFixed(3)),
      weight: Number(weight.toFixed(4)),
      contribution: Number(shapValue.toFixed(4)),
      shapValue: Number(shapValue.toFixed(4)),
      importance: 0,
      description: biomarker.description,
      status,
    });
  }

  const maxAbs = Math.max(...contributions.map((c) => Math.abs(c.shapValue)), 0.0001);
  for (const c of contributions) {
    c.importance = Number((Math.abs(c.shapValue) / maxAbs).toFixed(4));
  }
  contributions.sort((a, b) => b.importance - a.importance);

  const probability = sigmoid(logit);
  const sepsis = probability >= 0.5;
  const abnormalCount = contributions.filter((c) => c.status !== "normal").length;
  const severityScore = Math.min(
    1,
    probability * 0.72 + (abnormalCount / BIOMARKERS.length) * 0.45,
  );

  let severity = "Low";
  if (severityScore >= 0.75) severity = "Severe";
  else if (severityScore >= 0.5) severity = "Moderate";

  const topDrivers = contributions.slice(0, 5);
  const driverText = topDrivers
    .slice(0, 3)
    .map(
      (d) =>
        `${d.label} (${d.value.toFixed(2)}, SHAP ${d.shapValue >= 0 ? "+" : ""}${d.shapValue.toFixed(2)})`,
    )
    .join(", ");

  const summary = sepsis
    ? `Trained ML model indicates ${severity.toLowerCase()} sepsis risk (${(probability * 100).toFixed(1)}% probability). Top SHAP drivers: ${driverText}.`
    : `Trained ML model indicates low sepsis risk (${((1 - probability) * 100).toFixed(1)}% confidence negative). Key markers: ${driverText}.`;

  return {
    sepsis,
    probability: Number(probability.toFixed(6)),
    severity,
    severityScore: Number(severityScore.toFixed(6)),
    logit: Number(logit.toFixed(4)),
    baseValue: expectedBaseValue,
    missingBiomarkers: missingCount,
    modelVersion,
    algorithm,
    contributions,
    topDrivers,
    summary,
  };
}

// Primary entry point used by server & offline fallback:
// Keeps the existing Baseline scoring contract intact while attaching full ML prediction + SHAP + comparison.
export function scoreRecordWithComparison(record) {
  const baseline = scoreRecord(record);
  const ml = predictWithML(record);

  return {
    ...baseline,
    modelVersion: "hybrid-baseline-ml-v1",
    ml,
    comparison: {
      agreement: baseline.sepsis === ml.sepsis,
      probabilityDelta: Number((ml.probability - baseline.probability).toFixed(4)),
      baseline: {
        modelVersion: "baseline-formula-v1",
        sepsis: baseline.sepsis,
        probability: Number(baseline.probability.toFixed(6)),
        severity: baseline.severity,
        severityScore: Number(baseline.severityScore.toFixed(6)),
      },
      ml: {
        modelVersion: ml.modelVersion,
        algorithm: ml.algorithm,
        sepsis: ml.sepsis,
        probability: ml.probability,
        severity: ml.severity,
        severityScore: ml.severityScore,
        baseValue: ml.baseValue,
        missingBiomarkers: ml.missingBiomarkers,
        topDrivers: ml.topDrivers,
        summary: ml.summary,
      },
    },
  };
}
