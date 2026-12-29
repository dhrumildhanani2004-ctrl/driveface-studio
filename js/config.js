// App configuration & localStorage settings manager

export const MODEL_URLS = [
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/",
  "https://unpkg.com/@vladmandic/face-api/model/"
];

export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";

// Max dimension used during face detection so large DSLR photos stay fast
export const MAX_SCAN_DIMENSION = 960;

// Sensitivity presets mapping distance threshold -> friendly label
export function getSensitivityLabel(threshold) {
  if (threshold <= 0.42) return "Strict (Exact Match)";
  if (threshold <= 0.48) return "High Precision";
  if (threshold <= 0.54) return "Balanced (Recommended)";
  return "Broad (More Photos)";
}

const STORAGE_KEY = "driveface_settings_v1";

export function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { apiKey: "", clientId: "", theme: "light", lastFolderUrl: "", includeKeyInLink: true };
    }
    const parsed = JSON.parse(raw);
    return {
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "",
      clientId: typeof parsed.clientId === "string" ? parsed.clientId.trim() : "",
      theme: parsed.theme === "dark" ? "dark" : "light",
      lastFolderUrl: typeof parsed.lastFolderUrl === "string" ? parsed.lastFolderUrl : "",
      includeKeyInLink: parsed.includeKeyInLink !== false
    };
  } catch {
    return { apiKey: "", clientId: "", theme: "light", lastFolderUrl: "", includeKeyInLink: true };
  }
}

export function saveSettings(partial) {
  const next = { ...loadSettings(), ...partial };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function formatBytes(bytes) {
  if (!bytes || Number.isNaN(bytes)) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}
