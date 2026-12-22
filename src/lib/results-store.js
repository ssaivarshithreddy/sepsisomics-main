import { apiRequest, getSession } from "@/lib/api";
import { scoreRecordWithComparison } from "@/lib/ml-engine";

function getStorageKey() {
  const userId = getSession()?.user?.id || "anon";
  return `sepsiomics:predictions:${userId}`;
}

function getLocalPredictions() {
  try {
    const raw = localStorage.getItem(getStorageKey());
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function setLocalPredictions(predictions) {
  try {
    localStorage.setItem(getStorageKey(), JSON.stringify(predictions));
  } catch {
    // ignore quota errors
  }
}

function fromApi(prediction) {
  return {
    id: prediction.id,
    patientId: prediction.patient_identifier || prediction.patient_id || "Patient",
    createdAt: prediction.created_at,
    record: prediction.record,
    result: prediction.result,
  };
}

function isOfflineDeviceSession() {
  return String(getSession()?.access_token || "").startsWith("offline-device-token:");
}

export async function getPredictions() {
  if (!isOfflineDeviceSession()) {
    try {
      const page = await apiRequest("/predictions?limit=100");
      if (page && Array.isArray(page.data)) {
        const mapped = page.data.map(fromApi);
        setLocalPredictions(mapped);
        return mapped;
      }
    } catch (err) {
      console.warn("Backend unavailable, loading cached predictions:", err);
    }
  }
  return getLocalPredictions();
}

export async function savePredictions(records) {
  if (!isOfflineDeviceSession()) {
    try {
      const predictions = await apiRequest("/predictions/batch", {
        method: "POST",
        body: JSON.stringify({ records }),
      });
      if (Array.isArray(predictions)) {
        const mapped = predictions.map(fromApi);
        setLocalPredictions(mapped);
        return mapped;
      }
    } catch (err) {
      console.warn("Backend unavailable, scoring cohort locally:", err);
    }
  }

  const fallback = records.map((record, idx) => {
    const patientId = record.patient_id || record.id || `Patient ${idx + 1}`;
    const result = scoreRecordWithComparison(record);
    return {
      id: `local-${Date.now()}-${idx}`,
      patientId: String(patientId),
      createdAt: new Date().toISOString(),
      record,
      result,
    };
  });

  setLocalPredictions(fallback);
  return fallback;
}

export async function clearPredictions() {
  if (!isOfflineDeviceSession()) {
    try {
      await apiRequest("/predictions", { method: "DELETE" });
    } catch {
      // ignore offline error
    }
  }
  localStorage.removeItem(getStorageKey());
}
