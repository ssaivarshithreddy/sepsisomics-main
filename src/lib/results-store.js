import { scoreRecord } from "@/lib/sepsis-model";

const LOCAL_STORAGE_KEY = "sepsiomics:offline_predictions";

function getLocalPredictions() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function setLocalPredictions(predictions) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(predictions));
  } catch {
    // ignore quota errors
  }
}

export async function getPredictions() {
  return getLocalPredictions();
}

export async function savePredictions(records) {
  const predictions = records.map((record, idx) => {
    const patientId = record.patient_id || record.id || `Patient ${idx + 1}`;
    const result = scoreRecord(record);
    return {
      id: `local-${Date.now()}-${idx}`,
      patientId: String(patientId),
      createdAt: new Date().toISOString(),
      record,
      result,
    };
  });

  setLocalPredictions(predictions);
  return predictions;
}

export async function clearPredictions() {
  localStorage.removeItem(LOCAL_STORAGE_KEY);
}
