// Google Drive API v3 client supporting:
// 1) Public/shared folders via Google API Key
// 2) Personal private Google Drive via Google Identity Services OAuth 2.0

import { DRIVE_API_BASE, GOOGLE_DRIVE_SCOPE } from "./config.js";

let proxyCheckPromise = null;

/**
 * Checks once whether our local zero-API-key Python Drive proxy (/api/health) is available.
 */
export async function detectLocalProxy() {
  if (proxyCheckPromise) return proxyCheckPromise;
  const checkOnce = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch("/api/health", { signal: controller.signal, cache: "no-store" });
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(data?.ok && data?.mode === "local-proxy");
    } finally {
      clearTimeout(timer);
    }
  };
  const p = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const ok = await checkOnce();
        if (ok) return true;
      } catch {
        // Retry once on transient mobile/Render latency
      }
    }
    proxyCheckPromise = null;
    return false;
  })();
  proxyCheckPromise = p;
  return p;
}

async function listDriveImagesViaProxy({ folderId, recursive = true, onProgress }) {
  const res = await fetch(
    `/api/drive/folder?id=${encodeURIComponent(folderId)}&recursive=${recursive ? "1" : "0"}`,
    { cache: "no-store" }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Drive folder load failed (${res.status}).`);
  }
  const files = Array.isArray(data.files) ? data.files : [];
  onProgress?.(files.length, data.foldersVisited || 1);
  return files.map((file) => ({
    id: file.id,
    cacheKey: `drive:${file.id}:proxy`,
    source: "drive",
    sourceMode: "proxy",
    name: file.name || `photo-${file.id}.jpg`,
    mimeType: file.mimeType || "image/jpeg",
    size: 0,
    modifiedTime: 0,
    thumbnailLink: "",
    apiKey: "",
    accessToken: ""
  }));
}

/**
 * Extracts a Google Drive folder ID from a URL or raw ID string.
 */
export function extractFolderId(input) {
  const value = (input || "").trim();
  if (!value) return null;

  // Match /folders/<id>
  const folderMatch = value.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (folderMatch) return folderMatch[1];

  // Match ?id=<id> or &id=<id>
  const queryMatch = value.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (queryMatch) return queryMatch[1];

  // Raw Drive ID
  if (/^[a-zA-Z0-9_-]{10,}$/.test(value)) return value;

  return null;
}

function buildAuthHeaders(accessToken) {
  return accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
}

async function driveFetchJson(url, { apiKey, accessToken }) {
  const finalUrl = !accessToken && apiKey
    ? `${url}${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(apiKey)}`
    : url;

  const res = await fetch(finalUrl, {
    headers: buildAuthHeaders(accessToken)
  });

  if (!res.ok) {
    let errMsg = `Google Drive error (${res.status})`;
    try {
      const data = await res.json();
      const apiMsg = data?.error?.message;
      if (res.status === 403) {
        errMsg = `Access denied (403): Check API Key restrictions / Drive API enabled, aur folder "Anyone with the link can view" set hona chahiye. (${apiMsg || ""})`;
      } else if (res.status === 404) {
        errMsg = "Folder nahi mila (404). Drive link/ID verify karein aur folder sharing public check karein.";
      } else if (res.status === 401) {
        errMsg = "Google login expire ho gaya. Kripya dobara Sign In karein.";
      } else if (apiMsg) {
        errMsg = apiMsg;
      }
    } catch {
      // Keep default error message
    }
    throw new Error(errMsg);
  }

  return res.json();
}

/**
 * Lists all folders visible in the authenticated user's Google Drive.
 */
export async function listUserFolders(accessToken) {
  const folders = [];
  let pageToken = "";
  do {
    const q = encodeURIComponent("mimeType = 'application/vnd.google-apps.folder' and trashed = false");
    const params = `q=${q}&pageSize=100&fields=nextPageToken,files(id,name)&orderBy=name${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const data = await driveFetchJson(`${DRIVE_API_BASE}/files?${params}`, { accessToken });
    if (Array.isArray(data.files)) {
      folders.push(...data.files);
    }
    pageToken = data.nextPageToken || "";
  } while (pageToken && folders.length < 300);

  return folders;
}

/**
 * Lists all image files in a Drive folder (optionally traversing subfolders).
 * If folderId === "ALL", lists all images across the user's entire Drive (requires OAuth).
 */
export async function listDriveImages({
  folderId,
  recursive = true,
  apiKey = "",
  accessToken = "",
  onProgress
}) {
  // Zero-API-key fallback for PUBLIC folders when running via server.py
  if (!apiKey && !accessToken && folderId !== "ALL") {
    const hasProxy = await detectLocalProxy();
    if (hasProxy) {
      return listDriveImagesViaProxy({ folderId, recursive, onProgress });
    }
  }

  const images = [];
  const seenFileIds = new Set();

  if (folderId === "ALL") {
    let pageToken = "";
    do {
      const q = encodeURIComponent("mimeType contains 'image/' and trashed = false");
      const params =
        `q=${q}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true` +
        `&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,thumbnailLink)` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");

      const data = await driveFetchJson(`${DRIVE_API_BASE}/files?${params}`, { accessToken });
      for (const file of data.files || []) {
        if (!seenFileIds.has(file.id) && file.mimeType?.startsWith("image/")) {
          seenFileIds.add(file.id);
          images.push(normalizeDriveItem(file, apiKey, accessToken));
        }
      }
      onProgress?.(images.length, 1);
      pageToken = data.nextPageToken || "";
    } while (pageToken);

    return images;
  }

  // BFS queue for folder & optional subfolder scanning
  const queue = [folderId];
  const visitedFolders = new Set([folderId]);

  while (queue.length > 0) {
    const currentFolder = queue.shift();
    let pageToken = "";

    do {
      const rawQuery = `'${currentFolder}' in parents and trashed = false and (mimeType contains 'image/' or mimeType = 'application/vnd.google-apps.folder')`;
      const q = encodeURIComponent(rawQuery);
      const params =
        `q=${q}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true` +
        `&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,thumbnailLink)` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");

      const data = await driveFetchJson(`${DRIVE_API_BASE}/files?${params}`, { apiKey, accessToken });

      for (const file of data.files || []) {
        if (file.mimeType === "application/vnd.google-apps.folder") {
          if (recursive && !visitedFolders.has(file.id)) {
            visitedFolders.add(file.id);
            queue.push(file.id);
          }
        } else if (file.mimeType?.startsWith("image/") && !seenFileIds.has(file.id)) {
          seenFileIds.add(file.id);
          images.push(normalizeDriveItem(file, apiKey, accessToken));
        }
      }

      onProgress?.(images.length, visitedFolders.size);
      pageToken = data.nextPageToken || "";
    } while (pageToken);
  }

  return images;
}

function normalizeDriveItem(file, apiKey, accessToken) {
  return {
    id: file.id,
    cacheKey: `drive:${file.id}:${file.modifiedTime || file.size || "0"}`,
    source: "drive",
    name: file.name || `photo-${file.id}.jpg`,
    mimeType: file.mimeType || "image/jpeg",
    size: file.size ? Number(file.size) : 0,
    modifiedTime: file.modifiedTime ? Date.parse(file.modifiedTime) : 0,
    thumbnailLink: file.thumbnailLink || "",
    apiKey,
    accessToken
  };
}

/**
 * Fetches an image blob sized for fast AI face scanning (uses alt=media with API key or Bearer token,
 * falling back cleanly so CORS works reliably in all browsers).
 */
export async function fetchDriveScanBlob(item) {
  if (item.sourceMode === "proxy") {
    const res = await fetch(`/api/drive/image?id=${encodeURIComponent(item.id)}&mode=scan`);
    if (!res.ok) throw new Error(`Scan image fetch failed (${res.status}) for ${item.name}`);
    return res.blob();
  }

  // Prefer alt=media for reliable CORS with API key / OAuth token
  // For very large files (> 12 MB), try thumbnailLink first to save bandwidth if CORS allows
  const tryThumbFirst = item.size > 12 * 1024 * 1024 && item.thumbnailLink;

  if (tryThumbFirst) {
    try {
      const sizedThumb = item.thumbnailLink.replace(/=s\d+$/, "=s1024");
      const thumbRes = await fetch(sizedThumb);
      if (thumbRes.ok) return await thumbRes.blob();
    } catch {
      // Fallback to alt=media below
    }
  }

  return fetchDriveFullBlob(item);
}

/**
 * Downloads the original full-resolution image blob from Google Drive.
 */
export async function fetchDriveFullBlob(item) {
  if (item.sourceMode === "proxy") {
    const res = await fetch(`/api/drive/image?id=${encodeURIComponent(item.id)}&mode=full`);
    if (!res.ok) throw new Error(`Download failed (${res.status}) for ${item.name}`);
    return res.blob();
  }

  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(item.id)}?alt=media&supportsAllDrives=true` +
    (!item.accessToken && item.apiKey ? `&key=${encodeURIComponent(item.apiKey)}` : "");

  const res = await fetch(url, {
    headers: buildAuthHeaders(item.accessToken)
  });

  if (!res.ok) {
    throw new Error(`Download failed (${res.status}) for ${item.name}`);
  }
  return res.blob();
}

/**
 * Initializes Google Identity Services OAuth popup token flow and returns an access token.
 */
export function requestGoogleAccessToken(clientId) {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2) {
      reject(new Error("Google Sign-In library load nahi hui. Internet check karke page refresh karein."));
      return;
    }

    const tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_DRIVE_SCOPE,
      callback: (response) => {
        if (response?.error) {
          reject(new Error(response.error_description || response.error || "Google Sign-In cancelled"));
          return;
        }
        resolve(response.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err?.message || "Google Sign-In popup closed ya block ho gaya."));
      }
    });

    tokenClient.requestAccessToken({ prompt: "select_account" });
  });
}

export async function fetchGoogleUserEmail(accessToken) {
  try {
    const res = await fetch(`${DRIVE_API_BASE}/about?fields=user(displayName,emailAddress)`, {
      headers: buildAuthHeaders(accessToken)
    });
    if (!res.ok) return "Connected to Google Drive";
    const data = await res.json();
    return data?.user?.emailAddress || data?.user?.displayName || "Connected to Google Drive";
  } catch {
    return "Connected to Google Drive";
  }
}
