// Photographer Multi-Client Studio Manager
// Handles client Drive CRUD, bulk parsing (10-15+ drives), unique shareable link encoding,
// WhatsApp message formatting, and JSON backup import/export.

import { extractFolderId } from "./drive-client.js";

const CLIENTS_KEY = "driveface_clients_v1";

function slugify(text) {
  return (text || "client-gallery")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36) || "client-gallery";
}

function shortId() {
  return Math.random().toString(36).slice(2, 7);
}

// UTF-8 safe Base64URL encode/decode for self-contained share links
function encodePayload(obj) {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodePayload(str) {
  const normalized = str.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "===".slice((normalized.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function loadClients() {
  try {
    const raw = localStorage.getItem(CLIENTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function saveClients(clients) {
  try {
    localStorage.setItem(CLIENTS_KEY, JSON.stringify(clients));
  } catch {
    // Ignore quota errors
  }
  return clients;
}

export function createClientRecord({ name, folderUrl, dateNote = "", recursive = true }) {
  const folderId = extractFolderId(folderUrl);
  if (!folderId) throw new Error("Please enter a valid Google Drive folder link or ID.");

  const cleanName = (name || "").trim() || "Client Gallery";
  const slug = `${slugify(cleanName)}-${shortId()}`;

  return {
    id: slug,
    name: cleanName,
    folderId,
    folderUrl: (folderUrl || "").trim() || `https://drive.google.com/drive/folders/${folderId}`,
    dateNote: (dateNote || "").trim(),
    recursive: Boolean(recursive),
    createdAt: Date.now()
  };
}

/**
 * Parses bulk lines for adding 10-15+ client drives at once.
 * Supports:
 *   Client Name | https://drive.google.com/drive/folders/...
 *   Client Name, https://drive.google.com/drive/folders/...
 *   Client Name | https://drive.google.com/drive/folders/... | 28 Dec 2026
 *   https://drive.google.com/drive/folders/...  (auto-named Client Gallery N)
 */
export function parseBulkClientLines(text, existingCount = 0) {
  const lines = (text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const valid = [];
  const invalid = [];

  lines.forEach((line, idx) => {
    let parts = [];
    if (line.includes("|")) {
      parts = line.split("|").map((p) => p.trim());
    } else if (line.includes("\t")) {
      parts = line.split("\t").map((p) => p.trim());
    } else if (line.includes(",") && line.indexOf(",") < line.indexOf("http")) {
      parts = line.split(",").map((p) => p.trim());
    } else {
      parts = [line];
    }

    let name = "";
    let folderUrl = "";
    let dateNote = "";

    if (parts.length === 1) {
      folderUrl = parts[0];
      name = `Client Gallery ${existingCount + valid.length + 1}`;
    } else if (parts.length === 2) {
      // Detect which part is the link
      if (extractFolderId(parts[1])) {
        name = parts[0];
        folderUrl = parts[1];
      } else if (extractFolderId(parts[0])) {
        folderUrl = parts[0];
        name = parts[1];
      } else {
        folderUrl = parts[1];
        name = parts[0];
      }
    } else {
      name = parts[0];
      folderUrl = parts[1];
      dateNote = parts.slice(2).join(" • ");
    }

    const folderId = extractFolderId(folderUrl);
    if (!folderId) {
      invalid.push({ lineNumber: idx + 1, raw: line, reason: "Invalid Drive folder link/ID" });
      return;
    }

    valid.push({
      name: name || `Client Gallery ${existingCount + valid.length + 1}`,
      folderUrl,
      folderId,
      dateNote
    });
  });

  return { valid, invalid };
}

/**
 * Generates an isolated shareable link for ONE client gallery.
 * Uses ?event=<slug>#cfg=<base64url> so the link is self-contained on ANY device.
 * Optionally includes the restricted API Key so clients don't need to configure anything.
 */
export function buildClientShareUrl(client, { apiKey = "", includeKey = true, preview = false } = {}) {
  const base = `${window.location.origin}${window.location.pathname}`;
  const params = new URLSearchParams();
  params.set("event", client.id);
  if (preview) params.set("preview", "1");

  const payload = {
    id: client.id,
    n: client.name,
    f: client.folderId,
    d: client.dateNote || "",
    r: client.recursive !== false ? 1 : 0
  };
  if (includeKey && apiKey) {
    payload.k = apiKey;
  }

  return `${base}?${params.toString()}#cfg=${encodePayload(payload)}`;
}

/**
 * Checks the current browser URL to see if this page was opened as an isolated client link.
 * Returns { client, apiKey, isPreview } or null when opened in Photographer Studio mode.
 */
export function parseActiveClientFromUrl(localClients = []) {
  const params = new URLSearchParams(window.location.search);
  const eventId = params.get("event");
  const isPreview = params.get("preview") === "1";

  if (!eventId) return null;

  // 1) Try self-contained #cfg= payload first (works on ANY device)
  const hash = window.location.hash || "";
  const cfgMatch = hash.match(/cfg=([A-Za-z0-9_-]+)/);
  if (cfgMatch) {
    try {
      const data = decodePayload(cfgMatch[1]);
      if (data?.f) {
        return {
          client: {
            id: data.id || eventId,
            name: data.n || "Event Photo Gallery",
            folderId: data.f,
            dateNote: data.d || "",
            recursive: data.r !== 0
          },
          apiKey: typeof data.k === "string" ? data.k : "",
          isPreview
        };
      }
    } catch (err) {
      console.warn("Could not decode client link config:", err);
    }
  }

  // 2) Fallback: lookup in photographer's localStorage by eventId
  const found = localClients.find((c) => c.id === eventId);
  if (found) {
    return { client: found, apiKey: "", isPreview };
  }

  return { missing: true, eventId, isPreview };
}

export function buildWhatsAppShareUrl(client, shareUrl) {
  const msg =
    `Hi! Photos from *${client.name}* are ready 📸\n\n` +
    `Open the link below and upload a selfie to automatically find and download your photos:\n${shareUrl}`;
  return `https://wa.me/?text=${encodeURIComponent(msg)}`;
}

// ---------- Shared Server Sync API (keeps all phones & PCs in sync) ----------
const MIGRATED_KEY = "driveface_clients_migrated_v1";

export function isLocalMigrationDone() {
  try {
    return localStorage.getItem(MIGRATED_KEY) === "1";
  } catch {
    return false;
  }
}

export function markLocalMigrationDone() {
  try {
    localStorage.setItem(MIGRATED_KEY, "1");
  } catch {
    // Ignore storage errors
  }
}

export async function fetchSharedClients() {
  const res = await fetch("/api/clients", { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed loading shared clients (${res.status})`);
  const data = await res.json();
  return Array.isArray(data?.clients) ? data.clients : [];
}

export async function fetchSharedClientById(clientId) {
  const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}`, { cache: "no-store" });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.client || null;
}

export async function syncLocalClientsToServer(localClients) {
  const res = await fetch("/api/clients/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clients: localClients || [] })
  });
  if (!res.ok) throw new Error(`Client sync failed (${res.status})`);
  const data = await res.json();
  return Array.isArray(data?.clients) ? data.clients : [];
}

export async function upsertSharedClients(records) {
  const list = Array.isArray(records) ? records : [records];
  const res = await fetch("/api/clients", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clients: list })
  });
  if (!res.ok) throw new Error(`Failed saving client (${res.status})`);
  const data = await res.json();
  return Array.isArray(data?.clients) ? data.clients : [];
}

export async function updateSharedClient(client) {
  const res = await fetch(`/api/clients/${encodeURIComponent(client.id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(client)
  });
  if (!res.ok) throw new Error(`Failed updating client (${res.status})`);
  const data = await res.json();
  return Array.isArray(data?.clients) ? data.clients : [];
}

export async function deleteSharedClient(clientId) {
  const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}`, {
    method: "DELETE"
  });
  if (!res.ok) throw new Error(`Failed deleting client (${res.status})`);
  const data = await res.json();
  return Array.isArray(data?.clients) ? data.clients : [];
}

export async function fetchAuthStatus() {
  const res = await fetch("/api/auth/status", { cache: "no-store", credentials: "same-origin" });
  if (!res.ok) return { authRequired: false, authenticated: true };
  return res.json();
}

export async function loginAdmin(password) {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Incorrect password.");
  return data;
}

export async function logoutAdmin() {
  await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
}
