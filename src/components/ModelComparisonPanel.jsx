import { useMemo, useState } from "react";
import {
  BrainCircuit,
  Scale,
  CheckCircle2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Database,
} from "lucide-react";
import { getModelInfo, predictWithML } from "@/lib/ml-engine";
import { scoreRecord } from "@/lib/sepsis-model";

export function ModelComparisonPanel({ record, result }) {
  const [showMetrics, setShowMetrics] = useState(true);

  const modelInfo = useMemo(() => getModelInfo(), []);

  const { baseline, ml, agreement, probabilityDelta } = useMemo(() => {
    if (result?.comparison && result?.ml) {
      return {
        baseline: result.comparison.baseline,
        ml: result.ml,
        agreement: result.comparison.agreement,
        probabilityDelta: result.comparison.probabilityDelta,
      };
    }
    const b = scoreRecord(record || {});
    const m = predictWithML(record || {});
    return {
      baseline: {
        modelVersion: "baseline-formula-v1",
        sepsis: b.sepsis,
        probability: b.probability,
        severity: b.severity,
        severityScore: b.severityScore,
      },
      ml: m,
      agreement: b.sepsis === m.sepsis,
      probabilityDelta: Number((m.probability - b.probability).toFixed(4)),
    };
  }, [record, result]);

  const mlMetrics = modelInfo.metrics.ml;
  const baseMetrics = modelInfo.metrics.baseline;
  const cm = mlMetrics.confusionMatrix;
  const topShap = (ml.contributions || []).slice(0, 6);
  const maxAbsShap = Math.max(...topShap.map((c) => Math.abs(c.shapValue || 0)), 0.01);

  return (
    <section className="space-y-4">
      {/* Side-by-Side Comparison Card */}
      <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Scale className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-display text-lg font-bold">
                Baseline Formula vs. Trained ML Model
              </h3>
              <p className="text-xs text-muted-foreground">
                Side-by-side comparison on this patient record with exact linear SHAP attributions
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                agreement
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-400"
              }`}
            >
              {agreement ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5" />
              )}
              {agreement ? "Models Agree" : "Models Diverge"}
            </span>
            <span className="rounded-full border border-border bg-muted/60 px-2.5 py-1 font-mono text-xs text-muted-foreground">
              &Delta;{" "}
              {(probabilityDelta * 100 >= 0 ? "+" : "") + (probabilityDelta * 100).toFixed(1)}%
            </span>
          </div>
        </div>

        <div className="mt-5 grid gap-4 md:grid-cols-2">
          {/* Baseline Card */}
          <div className="rounded-xl border border-border bg-muted/30 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Baseline Rule Formula
              </span>
              <span className="font-mono text-[10px] text-muted-foreground">
                {baseline.modelVersion}
              </span>
            </div>
            <div className="mt-3 flex items-baseline justify-between">
              <div className="font-display text-3xl font-bold">
                {(baseline.probability * 100).toFixed(1)}%
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  baseline.sepsis
                    ? "bg-red-500/15 text-red-600 dark:text-red-400"
                    : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                }`}
              >
                {baseline.sepsis ? "Sepsis Risk" : "No Sepsis"} · {baseline.severity}
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-slate-500 transition-all"
                style={{ width: `${Math.min(100, baseline.probability * 100)}%` }}
              />
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Fixed domain weights with midpoint z-scores and intercept bias (-2.2).
            </p>
          </div>

          {/* Trained ML Card */}
          <div className="rounded-xl border border-primary/40 bg-primary/5 p-4">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-primary">
                <BrainCircuit className="h-3.5 w-3.5" /> Trained ML Model
              </span>
              <span className="font-mono text-[10px] text-muted-foreground">
                {modelInfo.modelVersion}
              </span>
            </div>
            <div className="mt-3 flex items-baseline justify-between">
              <div className="font-display text-3xl font-bold text-primary">
                {(ml.probability * 100).toFixed(1)}%
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  ml.sepsis
                    ? "bg-red-500/15 text-red-600 dark:text-red-400"
                    : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                }`}
              >
                {ml.sepsis ? "Sepsis Risk" : "No Sepsis"} · {ml.severity}
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${Math.min(100, ml.probability * 100)}%` }}
              />
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              {modelInfo.algorithm} · Base risk {(ml.baseValue * 100).toFixed(1)}%
              {ml.missingBiomarkers > 0 ? ` · ${ml.missingBiomarkers} missing imputed` : ""}
            </p>
          </div>
        </div>

        {/* Exact Linear SHAP Values for this patient */}
        <div className="mt-6 border-t border-border pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold">
              Learned ML Feature Attributions (Exact SHAP, Log-Odds)
            </h4>
            <span className="text-[11px] text-muted-foreground">
              Positive (&gt; 0) increases sepsis risk · Negative (&lt; 0) lowers risk
            </span>
          </div>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            {topShap.map((item) => {
              const val = item.shapValue || 0;
              const pct = Math.min(100, (Math.abs(val) / maxAbsShap) * 100);
              const isPos = val >= 0;
              return (
                <div
                  key={item.key}
                  className="rounded-lg border border-border bg-background/60 p-3"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold">
                      {item.label}{" "}
                      <span className="font-normal text-muted-foreground">({item.category})</span>
                    </span>
                    <span
                      className={`font-mono font-bold ${
                        isPos
                          ? "text-red-600 dark:text-red-400"
                          : "text-emerald-600 dark:text-emerald-400"
                      }`}
                    >
                      {isPos ? "+" : ""}
                      {val.toFixed(2)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full ${isPos ? "bg-red-500" : "bg-emerald-500"}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
                    <span>Value: {item.value.toFixed(2)}</span>
                    <span>
                      Weight: {item.weight >= 0 ? "+" : ""}
                      {item.weight.toFixed(3)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Held-Out Test Evaluation & Confusion Matrix */}
      <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
        <button
          type="button"
          onClick={() => setShowMetrics((s) => !s)}
          className="flex w-full items-center justify-between text-left"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <Database className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-display text-lg font-bold">
                Model Evaluation &amp; Held-Out Test Metrics
              </h3>
              <p className="text-xs text-muted-foreground">
                80/20 stratified split (n={modelInfo.sampleCounts.train} train / n=
                {modelInfo.sampleCounts.test} test)
              </p>
            </div>
          </div>
          {showMetrics ? (
            <ChevronUp className="h-5 w-5 text-muted-foreground" />
          ) : (
            <ChevronDown className="h-5 w-5 text-muted-foreground" />
          )}
        </button>

        {showMetrics && (
          <div className="mt-5 space-y-5">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="py-2 pr-4 font-semibold">Metric</th>
                    <th className="py-2 pr-4 font-semibold text-primary">Trained ML Model</th>
                    <th className="py-2 font-semibold">Baseline Formula</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60 font-mono">
                  {[
                    ["AUC-ROC", mlMetrics.aucRoc.toFixed(4), baseMetrics.aucRoc.toFixed(4)],
                    [
                      "Accuracy",
                      `${(mlMetrics.accuracy * 100).toFixed(1)}%`,
                      `${(baseMetrics.accuracy * 100).toFixed(1)}%`,
                    ],
                    [
                      "Precision",
                      `${(mlMetrics.precision * 100).toFixed(1)}%`,
                      `${(baseMetrics.precision * 100).toFixed(1)}%`,
                    ],
                    [
                      "Recall (Sensitivity)",
                      `${(mlMetrics.recall * 100).toFixed(1)}%`,
                      `${(baseMetrics.recall * 100).toFixed(1)}%`,
                    ],
                    [
                      "Specificity",
                      `${(mlMetrics.specificity * 100).toFixed(1)}%`,
                      `${(baseMetrics.specificity * 100).toFixed(1)}%`,
                    ],
                    ["F1-Score", mlMetrics.f1Score.toFixed(4), baseMetrics.f1Score.toFixed(4)],
                    [
                      "Brier Score (lower is better)",
                      mlMetrics.brierScore.toFixed(4),
                      baseMetrics.brierScore.toFixed(4),
                    ],
                  ].map(([label, mlVal, baseVal]) => (
                    <tr key={label}>
                      <td className="py-2 pr-4 font-sans font-medium text-foreground">{label}</td>
                      <td className="py-2 pr-4 font-bold text-primary">{mlVal}</td>
                      <td className="py-2 text-muted-foreground">{baseVal}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-border bg-muted/30 p-4">
                <div className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  ML Confusion Matrix (n={modelInfo.sampleCounts.test})
                </div>
                <div className="grid grid-cols-2 gap-2 text-center">
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5">
                    <div className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400">
                      {cm.tn}
                    </div>
                    <div className="text-[10px] font-medium text-muted-foreground">
                      True Negative (TN)
                    </div>
                  </div>
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5">
                    <div className="font-mono text-lg font-bold text-amber-700 dark:text-amber-400">
                      {cm.fp}
                    </div>
                    <div className="text-[10px] font-medium text-muted-foreground">
                      False Positive (FP)
                    </div>
                  </div>
                  <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5">
                    <div className="font-mono text-lg font-bold text-red-700 dark:text-red-400">
                      {cm.fn}
                    </div>
                    <div className="text-[10px] font-medium text-muted-foreground">
                      False Negative (FN)
                    </div>
                  </div>
                  <div className="rounded-lg border border-primary/30 bg-primary/10 p-2.5">
                    <div className="font-mono text-lg font-bold text-primary">{cm.tp}</div>
                    <div className="text-[10px] font-medium text-muted-foreground">
                      True Positive (TP)
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-col justify-between rounded-xl border border-border bg-muted/30 p-4 text-xs">
                <div>
                  <div className="mb-1.5 font-semibold uppercase tracking-wider text-muted-foreground">
                    Training Dataset Disclosure
                  </div>
                  <p className="leading-relaxed text-foreground">{modelInfo.datasetSource}</p>
                </div>
                <div className="mt-3 rounded-lg bg-background/80 p-2.5 font-mono text-[11px] text-muted-foreground">
                  Retrain with real PhysioNet CSV:{" "}
                  <span className="font-semibold text-foreground">
                    npm run ml:train -- path/to/data.csv
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
