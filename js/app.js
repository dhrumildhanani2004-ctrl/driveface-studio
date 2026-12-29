// DriveFace Finder — Main Application Controller

import {
  loadSettings,
  saveSettings,
  getSensitivityLabel,
  formatBytes
} from "./config.js?v=9";
import { getCachedFaces, setCachedFaces, clearFaceCache } from "./cache.js?v=9";
import {
  loadModels,
  blobToScaledCanvas,
  detectAllFacesWithDescriptors,
  cropFaceThumbnail,
  findBestFaceMatch
} from "./face-engine.js?v=9";
import {
  extractFolderId,
  detectLocalProxy,
  listUserFolders,
  listDriveImages,
  fetchDriveScanBlob,
  fetchDriveFullBlob,
  requestGoogleAccessToken,
  fetchGoogleUserEmail
} from "./drive-client.js?v=9";
import {
  loadClients,
  saveClients,
  createClientRecord,
  parseBulkClientLines,
  buildClientShareUrl,
  parseActiveClientFromUrl,
  buildWhatsAppShareUrl,
  isLocalMigrationDone,
  markLocalMigrationDone,
  fetchSharedClients,
  fetchSharedClientById,
  syncLocalClientsToServer,
  upsertSharedClients,
  updateSharedClient,
  deleteSharedClient,
  fetchAuthStatus,
  loginAdmin,
  logoutAdmin
} from "./studio.js?v=9";

// ---------- Application State ----------
const state = {
  settings: loadSettings(),
  clients: loadClients(),
  editingClientId: null,
  activeView: "studio", // "studio" | "scan"
  activeClientPortal: null, // { client, apiKey, isPreview } when opened via unique client link
  hasLocalProxy: false,
  selfieCanvas: null,
  selfieFaces: [], // [{ box, score, descriptor, thumb }]
  selectedFaceIndex: 0,
  sourceItems: [], // Normalized Drive or Local photo items
  matches: [], // [{ item, distance, percent, box, previewUrl }]
  selectedMatchIds: new Set(),
  objectUrls: new Set(),
  isScanning: false,
  cancelRequested: false,
  oauthToken: "",
  cameraStream: null,
  lightboxIndex: -1
};

// ---------- DOM Shortcuts ----------
const $ = (id) => document.getElementById(id);

const els = {
  aiStatusPill: $("aiStatusPill"),
  aiStatusText: $("aiStatusText"),
  themeToggleBtn: $("themeToggleBtn"),

  stepChip1: $("stepChip1"),
  stepChip2: $("stepChip2"),
  stepChip3: $("stepChip3"),

  // Selfie
  selfieDropzone: $("selfieDropzone"),
  selfieInput: $("selfieInput"),
  selfieEmptyState: $("selfieEmptyState"),
  selfiePreviewWrap: $("selfiePreviewWrap"),
  selfieCanvas: $("selfieCanvas"),
  selfieScanningOverlay: $("selfieScanningOverlay"),
  selfieScanningText: $("selfieScanningText"),
  clearSelfieBtn: $("clearSelfieBtn"),
  browseSelfieBtn: $("browseSelfieBtn"),
  openCameraBtn: $("openCameraBtn"),
  facePicker: $("facePicker"),
  facePickerList: $("facePickerList"),
  selfieFeedback: $("selfieFeedback"),

  // Source tabs
  tabButtons: Array.from(document.querySelectorAll(".tab-btn")),
  tabPanels: {
    "drive-link": $("panelDriveLink"),
    "drive-auth": $("panelDriveAuth"),
    local: $("panelLocal")
  },
  driveFolderInput: $("driveFolderInput"),
  loadDriveLinkBtn: $("loadDriveLinkBtn"),
  recursiveLinkCheck: $("recursiveLinkCheck"),
  apiKeyBanner: $("apiKeyBanner"),
  apiKeyBannerMsg: $("apiKeyBannerMsg"),
  bannerOpenSettingsBtn: $("bannerOpenSettingsBtn"),

  // OAuth
  oauthSignedOutView: $("oauthSignedOutView"),
  oauthSignedInView: $("oauthSignedInView"),
  googleSignInBtn: $("googleSignInBtn"),
  googleSignOutBtn: $("googleSignOutBtn"),
  clientIdBanner: $("clientIdBanner"),
  clientIdBannerMsg: $("clientIdBannerMsg"),
  bannerClientSettingsBtn: $("bannerClientSettingsBtn"),
  oauthUserEmail: $("oauthUserEmail"),
  oauthFolderSelect: $("oauthFolderSelect"),
  loadOauthPhotosBtn: $("loadOauthPhotosBtn"),
  recursiveOauthCheck: $("recursiveOauthCheck"),

  // Local
  localDropzone: $("localDropzone"),
  localFolderInput: $("localFolderInput"),
  localFilesInput: $("localFilesInput"),
  pickLocalFolderBtn: $("pickLocalFolderBtn"),
  pickLocalFilesBtn: $("pickLocalFilesBtn"),

  // Source Summary & Scan controls
  sourceSummary: $("sourceSummary"),
  sourceSummaryText: $("sourceSummaryText"),
  clearSourceBtn: $("clearSourceBtn"),
  sensitivitySlider: $("sensitivitySlider"),
  sensitivityLabel: $("sensitivityLabel"),
  startScanBtn: $("startScanBtn"),
  stopScanBtn: $("stopScanBtn"),

  // Progress
  progressSection: $("progressSection"),
  scanningThumb: $("scanningThumb"),
  progressTitle: $("progressTitle"),
  progressSub: $("progressSub"),
  statScanned: $("statScanned"),
  statMatched: $("statMatched"),
  statCached: $("statCached"),
  progressBarTrack: $("progressBarTrack"),
  progressBarFill: $("progressBarFill"),

  // Results
  resultsSection: $("resultsSection"),
  resultsCountPill: $("resultsCountPill"),
  sortSelect: $("sortSelect"),
  selectAllBtn: $("selectAllBtn"),
  downloadSelectedBtn: $("downloadSelectedBtn"),
  downloadSelectedLabel: $("downloadSelectedLabel"),
  downloadAllBtn: $("downloadAllBtn"),
  downloadAllLabel: $("downloadAllLabel"),
  galleryGrid: $("galleryGrid"),
  emptyResultsState: $("emptyResultsState"),
  retryBroadBtn: $("retryBroadBtn"),

  // Camera Modal
  cameraModal: $("cameraModal"),
  cameraVideo: $("cameraVideo"),
  closeCameraBtn: $("closeCameraBtn"),
  cancelCameraBtn: $("cancelCameraBtn"),
  capturePhotoBtn: $("capturePhotoBtn"),

  // Lightbox Modal
  lightboxModal: $("lightboxModal"),
  lightboxTitle: $("lightboxTitle"),
  lightboxMatchBadge: $("lightboxMatchBadge"),
  toggleFaceBoxCheck: $("toggleFaceBoxCheck"),
  lightboxDownloadBtn: $("lightboxDownloadBtn"),
  closeLightboxBtn: $("closeLightboxBtn"),
  lightboxPrevBtn: $("lightboxPrevBtn"),
  lightboxNextBtn: $("lightboxNextBtn"),
  lightboxImg: $("lightboxImg"),
  lightboxOverlay: $("lightboxOverlay"),
  lightboxFooter: $("lightboxFooter"),

  // Settings Modal
  openSettingsBtn: $("openSettingsBtn"),
  settingsModal: $("settingsModal"),
  closeSettingsBtn: $("closeSettingsBtn"),
  cancelSettingsBtn: $("cancelSettingsBtn"),
  saveSettingsBtn: $("saveSettingsBtn"),
  resetSettingsBtn: $("resetSettingsBtn"),
  apiKeyInput: $("apiKeyInput"),
  clientIdInput: $("clientIdInput"),
  currentOriginCode: $("currentOriginCode"),
  copyOriginBtn: $("copyOriginBtn"),

  clearCacheBtn: $("clearCacheBtn"),
  toastContainer: $("toastContainer"),

  // Studio Dashboard & Navigation
  previewBanner: $("previewBanner"),
  previewBannerText: $("previewBannerText"),
  studioNav: $("studioNav"),
  navClientsBtn: $("navClientsBtn"),
  navQuickScanBtn: $("navQuickScanBtn"),
  brandLink: $("brandLink"),
  brandText: $("brandText"),
  studioView: $("studioView"),
  scannerView: $("scannerView"),
  scannerWorkspace: $("scannerWorkspace"),
  scannerHeroBadgeText: $("scannerHeroBadgeText"),
  heroTitle: $("heroTitle"),
  scannerHeroSubtitle: $("scannerHeroSubtitle"),
  clientEventMeta: $("clientEventMeta"),
  clientDatePill: $("clientDatePill"),
  clientGalleryStatus: $("clientGalleryStatus"),
  stepChip2Label: $("stepChip2Label"),
  invalidClientLinkCard: $("invalidClientLinkCard"),
  sourceCard: $("sourceCard"),
  sourceCardHeader: $("sourceCardHeader"),
  sourceTabs: $("sourceTabs"),

  statTotalClients: $("statTotalClients"),
  statTotalLinks: $("statTotalLinks"),
  statApiKeyStatus: $("statApiKeyStatus"),
  studioApiBanner: $("studioApiBanner"),
  studioOpenSettingsBtn: $("studioOpenSettingsBtn"),
  openAddClientBtn: $("openAddClientBtn"),
  openBulkAddBtn: $("openBulkAddBtn"),
  emptyAddClientBtn: $("emptyAddClientBtn"),
  emptyBulkAddBtn: $("emptyBulkAddBtn"),
  copyAllLinksBtn: $("copyAllLinksBtn"),
  exportClientsBtn: $("exportClientsBtn"),
  importClientsBtn: $("importClientsBtn"),
  importClientsInput: $("importClientsInput"),
  clientsGrid: $("clientsGrid"),
  studioEmptyState: $("studioEmptyState"),

  // Add/Edit Client Modal
  clientModal: $("clientModal"),
  clientModalTitle: $("clientModalTitle"),
  closeClientModalBtn: $("closeClientModalBtn"),
  cancelClientModalBtn: $("cancelClientModalBtn"),
  saveClientBtn: $("saveClientBtn"),
  clientNameInput: $("clientNameInput"),
  clientFolderUrlInput: $("clientFolderUrlInput"),
  clientDateInput: $("clientDateInput"),
  clientRecursiveCheck: $("clientRecursiveCheck"),

  // Bulk Add Modal
  bulkAddModal: $("bulkAddModal"),
  closeBulkAddBtn: $("closeBulkAddBtn"),
  cancelBulkAddBtn: $("cancelBulkAddBtn"),
  bulkClientsTextarea: $("bulkClientsTextarea"),
  bulkRecursiveCheck: $("bulkRecursiveCheck"),
  bulkPreviewBar: $("bulkPreviewBar"),
  submitBulkAddBtn: $("submitBulkAddBtn"),

  includeKeyInLinkCheck: $("includeKeyInLinkCheck")
};

// ---------- Utilities ----------
function trackObjectUrl(url) {
  state.objectUrls.add(url);
  return url;
}

function revokeAllMatchUrls() {
  for (const m of state.matches) {
    if (m.previewUrl?.startsWith("blob:")) {
      URL.revokeObjectURL(m.previewUrl);
      state.objectUrls.delete(m.previewUrl);
    }
  }
}

function showToast(message, type = "info", duration = 3800) {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  els.toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 200ms ease";
    setTimeout(() => el.remove(), 220);
  }, duration);
}

function setAiStatus(mode, text) {
  els.aiStatusPill.classList.remove("loading", "ready", "error");
  if (mode) els.aiStatusPill.classList.add(mode);
  els.aiStatusText.textContent = text;
}

function setSelfieFeedback(type, text) {
  if (!text) {
    els.selfieFeedback.classList.add("hidden");
    return;
  }
  els.selfieFeedback.className = `inline-feedback ${type}`;
  els.selfieFeedback.textContent = text;
  els.selfieFeedback.classList.remove("hidden");
}

function updateStepIndicators() {
  const hasSelfie = state.selfieFaces.length > 0;
  const hasSource = state.sourceItems.length > 0;
  const hasMatches = state.matches.length > 0;

  els.stepChip1.classList.toggle("done", hasSelfie);
  els.stepChip1.classList.toggle("active", !hasSelfie);

  els.stepChip2.classList.toggle("done", hasSource);
  els.stepChip2.classList.toggle("active", hasSelfie && !hasSource);

  els.stepChip3.classList.toggle("done", hasMatches);
  els.stepChip3.classList.toggle("active", hasSelfie && hasSource && !hasMatches);

  els.startScanBtn.disabled = !(hasSelfie && hasSource) || state.isScanning;
}

function updateCredentialBanners() {
  const hasKey = Boolean(state.settings.apiKey);
  const hasClientId = Boolean(state.settings.clientId);
  const canUsePublicDrive = hasKey || state.hasLocalProxy;

  els.apiKeyBanner.classList.toggle("hidden", canUsePublicDrive);
  els.clientIdBanner.classList.toggle("hidden", hasClientId);
  els.studioApiBanner.classList.toggle("hidden", canUsePublicDrive);

  if (els.statApiKeyStatus) {
    if (hasKey) {
      els.statApiKeyStatus.textContent = "API Key Connected";
      els.statApiKeyStatus.classList.add("ok");
    } else if (state.hasLocalProxy) {
      els.statApiKeyStatus.textContent = "No-Key Mode Ready";
      els.statApiKeyStatus.classList.add("ok");
    } else {
      els.statApiKeyStatus.textContent = "Not Set";
      els.statApiKeyStatus.classList.remove("ok");
    }
  }
}

// ---------- Studio View Switching & Client CRUD ----------
function switchMainView(view) {
  state.activeView = view === "scan" ? "scan" : "studio";
  const isStudio = state.activeView === "studio";

  els.studioView.classList.toggle("hidden", !isStudio);
  els.scannerView.classList.toggle("hidden", isStudio);
  els.navClientsBtn.classList.toggle("active", isStudio);
  els.navQuickScanBtn.classList.toggle("active", !isStudio);
}

function getClientLink(client, preview = false) {
  return buildClientShareUrl(client, {
    apiKey: state.settings.apiKey,
    includeKey: state.settings.includeKeyInLink,
    preview
  });
}

function renderClientsDashboard() {
  const total = state.clients.length;
  els.statTotalClients.textContent = String(total);
  els.statTotalLinks.textContent = String(total);
  els.copyAllLinksBtn.disabled = total === 0;
  els.exportClientsBtn.disabled = total === 0;
  els.studioEmptyState.classList.toggle("hidden", total > 0);
  els.clientsGrid.innerHTML = "";

  state.clients.forEach((client) => {
    const shareUrl = getClientLink(client, false);
    const previewUrl = getClientLink(client, true);
    const card = document.createElement("article");
    card.className = "card client-card";

    const initials = (client.name || "G")
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || "")
      .join("");

    const head = document.createElement("div");
    head.className = "client-card-head";

    const titleBlock = document.createElement("div");
    titleBlock.className = "client-title-block";
    titleBlock.innerHTML = `
      <div class="client-avatar" aria-hidden="true"></div>
      <div style="min-width:0">
        <h3 class="client-name"></h3>
        <div class="client-subtitle"></div>
      </div>
    `;
    titleBlock.querySelector(".client-avatar").textContent = initials;
    titleBlock.querySelector(".client-name").textContent = client.name;
    titleBlock.querySelector(".client-subtitle").textContent = client.dateNote || "Private Event Gallery";

    const iconActions = document.createElement("div");
    iconActions.className = "client-icon-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "icon-btn icon-only";
    editBtn.title = "Edit gallery";
    editBtn.setAttribute("aria-label", `Edit ${client.name}`);
    editBtn.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
    editBtn.addEventListener("click", () => openClientModal(client));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "icon-btn icon-only danger-hover";
    delBtn.title = "Delete gallery";
    delBtn.setAttribute("aria-label", `Delete ${client.name}`);
    delBtn.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
    delBtn.addEventListener("click", () => deleteClient(client.id));

    iconActions.append(editBtn, delBtn);
    head.append(titleBlock, iconActions);

    const actionsBar = document.createElement("div");
    actionsBar.className = "client-actions-bar";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn btn-secondary btn-sm";
    copyBtn.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span>Copy Link</span>`;
    copyBtn.addEventListener("click", async () => {
      const label = copyBtn.querySelector("span");
      try {
        await navigator.clipboard.writeText(shareUrl);
        label.textContent = "Copied";
        showToast(`${client.name} link copied`, "success", 2000);
        setTimeout(() => { label.textContent = "Copy Link"; }, 1800);
      } catch {
        showToast("Could not copy link", "warning");
      }
    });

    const waBtn = document.createElement("a");
    waBtn.href = buildWhatsAppShareUrl(client, shareUrl);
    waBtn.target = "_blank";
    waBtn.rel = "noopener noreferrer";
    waBtn.className = "btn btn-whatsapp-soft btn-sm";
    waBtn.textContent = "WhatsApp";

    const previewBtn = document.createElement("a");
    previewBtn.href = previewUrl;
    previewBtn.className = "btn btn-ghost btn-sm btn-preview-icon";
    previewBtn.title = "Open client preview";
    previewBtn.setAttribute("aria-label", `Preview ${client.name}`);
    previewBtn.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;

    actionsBar.append(copyBtn, waBtn, previewBtn);
    card.append(head, actionsBar);
    els.clientsGrid.appendChild(card);
  });
}

function openClientModal(client = null) {
  state.editingClientId = client ? client.id : null;
  els.clientModalTitle.textContent = client ? "Edit Client Drive" : "Add Client Drive";
  els.saveClientBtn.textContent = client ? "Save Changes" : "Save & Generate Link";
  els.clientNameInput.value = client?.name || "";
  els.clientFolderUrlInput.value = client?.folderUrl || "";
  els.clientDateInput.value = client?.dateNote || "";
  els.clientRecursiveCheck.checked = client ? client.recursive !== false : true;
  els.clientModal.classList.remove("hidden");
  setTimeout(() => els.clientNameInput.focus(), 50);
}

function closeClientModal() {
  els.clientModal.classList.add("hidden");
  state.editingClientId = null;
}

async function handleSaveClient() {
  try {
    const record = createClientRecord({
      name: els.clientNameInput.value,
      folderUrl: els.clientFolderUrlInput.value,
      dateNote: els.clientDateInput.value,
      recursive: els.clientRecursiveCheck.checked
    });

    let finalRecord = record;
    const isEdit = Boolean(state.editingClientId);
    if (isEdit) {
      const existing = state.clients.find((c) => c.id === state.editingClientId);
      finalRecord = { ...record, id: existing?.id || state.editingClientId, createdAt: existing?.createdAt || record.createdAt };
      state.clients = state.clients.map((c) => (c.id === state.editingClientId ? finalRecord : c));
    } else {
      state.clients.unshift(finalRecord);
    }

    if (state.hasLocalProxy) {
      try {
        state.clients = isEdit ? await updateSharedClient(finalRecord) : await upsertSharedClients(finalRecord);
        markLocalMigrationDone();
      } catch (syncErr) {
        console.warn("Shared sync error:", syncErr);
        showToast("Could not sync to server — saved locally.", "warning");
      }
    }

    saveClients(state.clients);
    renderClientsDashboard();
    closeClientModal();
    showToast(isEdit ? `${finalRecord.name} updated` : `${finalRecord.name} added & synced`, "success");
  } catch (err) {
    showToast(err.message || "Could not save gallery.", "error");
  }
}

async function deleteClient(clientId) {
  const client = state.clients.find((c) => c.id === clientId);
  if (!client) return;
  if (!window.confirm(`Delete "${client.name}" from your Studio dashboard?`)) return;
  state.clients = state.clients.filter((c) => c.id !== clientId);
  if (state.hasLocalProxy) {
    try {
      state.clients = await deleteSharedClient(clientId);
      markLocalMigrationDone();
    } catch (syncErr) {
      console.warn("Shared delete sync error:", syncErr);
    }
  }
  saveClients(state.clients);
  renderClientsDashboard();
  showToast("Client gallery removed.");
}

// Bulk Add 10-15+ drives at once
function openBulkAddModal() {
  els.bulkClientsTextarea.value = "";
  updateBulkPreview();
  els.bulkAddModal.classList.remove("hidden");
  setTimeout(() => els.bulkClientsTextarea.focus(), 50);
}

function closeBulkAddModal() {
  els.bulkAddModal.classList.add("hidden");
}

function updateBulkPreview() {
  const raw = els.bulkClientsTextarea.value;
  if (!raw.trim()) {
    els.bulkPreviewBar.className = "bulk-preview-bar";
    els.bulkPreviewBar.textContent = "Paste client Drive links above to preview count.";
    els.submitBulkAddBtn.disabled = true;
    return;
  }

  const { valid, invalid } = parseBulkClientLines(raw, state.clients.length);
  if (valid.length === 0) {
    els.bulkPreviewBar.className = "bulk-preview-bar warn";
    els.bulkPreviewBar.textContent = `No valid Drive folder links found (${invalid.length} invalid line${invalid.length === 1 ? "" : "s"}).`;
    els.submitBulkAddBtn.disabled = true;
  } else if (invalid.length > 0) {
    els.bulkPreviewBar.className = "bulk-preview-bar warn";
    els.bulkPreviewBar.textContent = `Ready to add ${valid.length} client Drive${valid.length === 1 ? "" : "s"} (${invalid.length} line skipped).`;
    els.submitBulkAddBtn.disabled = false;
  } else {
    els.bulkPreviewBar.className = "bulk-preview-bar ok";
    els.bulkPreviewBar.textContent = `Ready to add ${valid.length} client Drive${valid.length === 1 ? "" : "s"} with unique share links!`;
    els.submitBulkAddBtn.disabled = false;
  }
}

async function handleBulkAddSubmit() {
  const { valid } = parseBulkClientLines(els.bulkClientsTextarea.value, state.clients.length);
  if (valid.length === 0) return;

  const recursive = els.bulkRecursiveCheck.checked;
  const newRecords = valid.map((item) =>
    createClientRecord({
      name: item.name,
      folderUrl: item.folderUrl,
      dateNote: item.dateNote,
      recursive
    })
  );

  state.clients = [...newRecords, ...state.clients];
  if (state.hasLocalProxy) {
    try {
      state.clients = await upsertSharedClients(newRecords);
      markLocalMigrationDone();
    } catch (syncErr) {
      console.warn("Bulk sync error:", syncErr);
      showToast("Could not sync to server — saved locally.", "warning");
    }
  }
  saveClients(state.clients);
  renderClientsDashboard();
  closeBulkAddModal();
  showToast(`${newRecords.length} galleries added & synced`, "success");
}

async function copyAllClientLinks() {
  if (state.clients.length === 0) return;
  const text = state.clients
    .map((c) => `${c.name}${c.dateNote ? ` (${c.dateNote})` : ""}\n${getClientLink(c, false)}`)
    .join("\n\n");
  try {
    await navigator.clipboard.writeText(text);
    showToast(`All ${state.clients.length} client links copied!`, "success");
  } catch {
    showToast("Clipboard permission denied.", "warning");
  }
}

function exportClientsBackup() {
  const blob = new Blob([JSON.stringify(state.clients, null, 2)], { type: "application/json" });
  const stamp = new Date().toISOString().slice(0, 10);
  triggerDownload(blob, `driveface-clients-backup-${stamp}.json`);
  showToast("Client list backup exported!", "success");
}

async function importClientsBackup(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const arr = JSON.parse(text);
    if (!Array.isArray(arr)) throw new Error("Invalid backup file format.");
    const existingIds = new Set(state.clients.map((c) => c.id));
    let added = 0;
    for (const item of arr) {
      if (item?.folderId && item?.name && !existingIds.has(item.id)) {
        state.clients.push(item);
        existingIds.add(item.id);
        added++;
      }
    }
    if (state.hasLocalProxy && added > 0) {
      try {
        state.clients = await upsertSharedClients(state.clients);
        markLocalMigrationDone();
      } catch (syncErr) {
        console.warn("Import sync error:", syncErr);
      }
    }
    saveClients(state.clients);
    renderClientsDashboard();
    showToast(`Imported ${added} client gallery${added === 1 ? "" : "ies"}!`, "success");
  } catch (err) {
    showToast(err.message || "Backup import failed.", "error");
  } finally {
    els.importClientsInput.value = "";
  }
}

// ---------- Isolated Client Portal Mode (?event=...#cfg=...) ----------
async function initClientPortalMode(portalInfo) {
  state.activeClientPortal = portalInfo;
  document.body.classList.add("client-mode");

  // Hide ALL photographer/studio UI so client only sees their own isolated gallery
  els.studioNav.classList.add("hidden");
  els.openSettingsBtn.classList.add("hidden");
  els.studioView.classList.add("hidden");
  els.scannerView.classList.remove("hidden");
  els.brandLink.href = window.location.href;

  if (portalInfo.isPreview) {
    els.previewBanner.classList.remove("hidden");
    els.previewBannerText.textContent = portalInfo.missing
      ? "Preview Mode — Invalid link"
      : `Preview Mode — Client exact view for "${portalInfo.client.name}"`;
  }

  if (portalInfo.missing) {
    els.scannerWorkspace.classList.add("hidden");
    els.invalidClientLinkCard.classList.remove("hidden");
    return;
  }

  const { client, apiKey: urlApiKey } = portalInfo;
  const activeApiKey = urlApiKey || state.settings.apiKey;

  document.title = `${client.name} — Find Your Photos`;
  els.brandText.textContent = client.name;
  els.scannerHeroBadgeText.textContent = "Private Event Photo Gallery — In-Browser AI Search";
  els.heroTitle.innerHTML = `<span class="gradient-text"></span>`;
  els.heroTitle.querySelector(".gradient-text").textContent = client.name;
  els.scannerHeroSubtitle.textContent =
    "Upload a selfie to find and download your photos from this gallery.";
  els.stepChip2Label.textContent = "Find My Photos";

  els.clientEventMeta.classList.remove("hidden");
  if (client.dateNote) {
    els.clientDatePill.textContent = client.dateNote;
    els.clientDatePill.classList.remove("hidden");
  }

  // Hide multi-source tabs & Drive Link input inside client view (strictly locked to THIS Drive!)
  els.sourceCardHeader.classList.add("hidden");
  els.sourceTabs.classList.add("hidden");
  Object.values(els.tabPanels).forEach((p) => p.classList.add("hidden"));
  els.sourceCard.classList.add("hidden");
  els.sourceSummary.classList.add("hidden");

  // Put sensitivity + Find My Photos cleanly under the selfie card
  const scanControls = document.querySelector(".scan-controls");
  if (scanControls) {
    $("selfieCard").appendChild(scanControls);
  }

  // Pre-load ONLY this single client's Google Drive folder in the background
  if (!activeApiKey && !state.hasLocalProxy) {
    els.clientGalleryStatus.textContent = "Google API Key required — add it in Settings";
    els.clientGalleryStatus.className = "client-gallery-status error";
    const notice = document.createElement("div");
    notice.className = "inline-feedback error";
    notice.style.marginTop = "8px";
    notice.textContent = portalInfo.isPreview
      ? "Google API Key is missing, so photos could not be loaded. Open Settings in the Studio Dashboard to add your key."
      : "Gallery setup incomplete — please contact your photographer.";
    const scanControlsEl = document.querySelector(".scan-controls");
    if (scanControlsEl) scanControlsEl.prepend(notice);
    showToast("Google API Key is missing. Please add it in Settings.", "error", 6000);
    return;
  }

  els.clientGalleryStatus.textContent = "Loading event gallery photos...";
  try {
    const items = await listDriveImages({
      folderId: client.folderId,
      recursive: client.recursive !== false,
      apiKey: activeApiKey,
      onProgress: (found) => {
        els.clientGalleryStatus.textContent = `Loading gallery... ${found} photos found`;
      }
    });

    if (items.length === 0) {
      els.clientGalleryStatus.textContent = "No photos found in this gallery";
      els.clientGalleryStatus.className = "client-gallery-status error";
      showToast("No images found in this gallery. Make sure the folder is shared publicly.", "warning", 5000);
    } else {
      state.sourceItems = items;
      els.clientGalleryStatus.textContent = `Ready — ${items.length} photos in this gallery`;
      els.clientGalleryStatus.className = "client-gallery-status ready";
      updateStepIndicators();
    }
  } catch (err) {
    console.error(err);
    els.clientGalleryStatus.textContent = "Gallery load failed";
    els.clientGalleryStatus.className = "client-gallery-status error";
    showToast(err.message || "Could not load event gallery.", "error", 5500);
  }
}

function applyTheme(theme) {
  const normalized = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", normalized);
  state.settings = saveSettings({ theme: normalized });
}

function sanitizeFilename(name) {
  return (name || "photo.jpg").replace(/[\\/:*?"<>|]+/g, "_");
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = sanitizeFilename(filename);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ---------- AI Model Boot ----------
async function ensureModelsLoaded() {
  try {
    await loadModels((msg) => {
      if (msg === "AI Ready") {
        setAiStatus("ready", "AI Model: Ready");
      } else {
        setAiStatus("loading", msg);
      }
      els.selfieScanningText.textContent = msg;
    });
    setAiStatus("ready", "AI Model: Ready");
  } catch (err) {
    setAiStatus("error", "AI Model: Error");
    throw err;
  }
}

// ---------- Step 1: Reference Selfie Handling ----------
async function handleSelfieFile(file) {
  if (!file || !file.type.startsWith("image/")) {
    showToast("Please select a valid image file (JPG, PNG, or WEBP).", "warning");
    return;
  }

  els.selfieEmptyState.classList.add("hidden");
  els.selfiePreviewWrap.classList.remove("hidden");
  els.selfieScanningOverlay.classList.remove("hidden");
  els.clearSelfieBtn.classList.remove("hidden");
  els.facePicker.classList.add("hidden");
  setSelfieFeedback("", "");

  try {
    const { canvas } = await blobToScaledCanvas(file, 960);
    state.selfieCanvas = canvas;
    drawSelfieOverlay(canvas, [], -1);

    await ensureModelsLoaded();
    els.selfieScanningText.textContent = "Detecting face...";

    const faces = await detectAllFacesWithDescriptors(canvas, 0.60, 48);
    if (faces.length === 0) {
      state.selfieFaces = [];
      state.selectedFaceIndex = 0;
      setSelfieFeedback("error", "No face detected. Please try a clear front-facing photo.");
      showToast("No face detected in reference photo.", "error");
    } else {
      state.selfieFaces = faces.map((f) => ({
        ...f,
        thumb: cropFaceThumbnail(canvas, f.box, 72)
      }));
      state.selectedFaceIndex = 0;
      drawSelfieOverlay(canvas, state.selfieFaces, 0);

      if (faces.length > 1) {
        renderFacePicker();
        setSelfieFeedback("warning", `${faces.length} faces detected. Select which person to search.`);
      } else {
        setSelfieFeedback("success", "Face detected. Now select a photo source or click Find My Photos.");
      }
    }
  } catch (err) {
    console.error(err);
    setSelfieFeedback("error", err.message || "Face detection failed.");
    showToast(err.message || "Failed to process selfie", "error");
  } finally {
    els.selfieScanningOverlay.classList.add("hidden");
    updateStepIndicators();
  }
}

function drawSelfieOverlay(sourceCanvas, faces, selectedIdx) {
  const out = els.selfieCanvas;
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext("2d");
  ctx.drawImage(sourceCanvas, 0, 0);

  faces.forEach((face, idx) => {
    const x = face.box.x * out.width;
    const y = face.box.y * out.height;
    const w = face.box.w * out.width;
    const h = face.box.h * out.height;
    const isSelected = idx === selectedIdx;

    ctx.lineWidth = Math.max(3, Math.round(out.width * 0.005));
    ctx.strokeStyle = isSelected ? "#10B981" : "rgba(255,255,255,0.75)";
    ctx.fillStyle = isSelected ? "rgba(16,185,129,0.12)" : "rgba(0,0,0,0.08)";

    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fill();
    ctx.stroke();

    if (faces.length > 1) {
      const label = isSelected ? `Selected #${idx + 1}` : `#${idx + 1}`;
      ctx.font = `700 ${Math.max(13, Math.round(out.width * 0.024))}px "DM Sans", sans-serif`;
      const tw = ctx.measureText(label).width + 12;
      const th = Math.max(22, Math.round(out.width * 0.036));
      ctx.fillStyle = isSelected ? "#10B981" : "#0F172A";
      ctx.beginPath();
      ctx.roundRect(x, Math.max(4, y - th - 4), tw, th, 6);
      ctx.fill();
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(label, x + 6, Math.max(4, y - th - 4) + th * 0.72);
    }
  });
}

function renderFacePicker() {
  els.facePickerList.innerHTML = "";
  state.selfieFaces.forEach((face, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `face-chip ${idx === state.selectedFaceIndex ? "selected" : ""}`;
    btn.innerHTML = `<img src="${face.thumb}" alt="Detected face ${idx + 1}" /><span>Face ${idx + 1}</span>`;
    btn.addEventListener("click", () => {
      state.selectedFaceIndex = idx;
      drawSelfieOverlay(state.selfieCanvas, state.selfieFaces, idx);
      renderFacePicker();
    });
    els.facePickerList.appendChild(btn);
  });
  els.facePicker.classList.remove("hidden");
}

function clearSelfie() {
  state.selfieCanvas = null;
  state.selfieFaces = [];
  state.selectedFaceIndex = 0;
  els.selfieInput.value = "";
  els.selfieEmptyState.classList.remove("hidden");
  els.selfiePreviewWrap.classList.add("hidden");
  els.clearSelfieBtn.classList.add("hidden");
  els.facePicker.classList.add("hidden");
  setSelfieFeedback("", "");
  updateStepIndicators();
}

// ---------- Camera Capture ----------
async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    showToast("Camera access is not supported in this browser.", "error");
    return;
  }
  try {
    state.cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 720 } },
      audio: false
    });
    els.cameraVideo.srcObject = state.cameraStream;
    els.cameraModal.classList.remove("hidden");
  } catch (err) {
    showToast("Camera permission denied or no camera found.", "error");
  }
}

function closeCamera() {
  if (state.cameraStream) {
    state.cameraStream.getTracks().forEach((t) => t.stop());
    state.cameraStream = null;
  }
  els.cameraVideo.srcObject = null;
  els.cameraModal.classList.add("hidden");
}

function captureCameraFrame() {
  const video = els.cameraVideo;
  if (!video.videoWidth || !video.videoHeight) return;

  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  // Un-mirror capture so text/faces match natural orientation
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  canvas.toBlob(
    (blob) => {
      if (blob) {
        const file = new File([blob], "selfie.jpg", { type: "image/jpeg" });
        closeCamera();
        handleSelfieFile(file);
      }
    },
    "image/jpeg",
    0.92
  );
}

// ---------- Step 2: Source Management ----------
function switchTab(tabId) {
  els.tabButtons.forEach((btn) => {
    const active = btn.dataset.tab === tabId;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  Object.entries(els.tabPanels).forEach(([key, panel]) => {
    panel.classList.toggle("active", key === tabId);
  });
}

function setSourceItems(items, label) {
  state.sourceItems = items;
  if (items.length > 0) {
    els.sourceSummaryText.textContent = `${items.length} photos ready (${label})`;
    els.sourceSummary.classList.remove("hidden");
  } else {
    els.sourceSummary.classList.add("hidden");
  }
  updateStepIndicators();
}

function clearSource() {
  state.sourceItems = [];
  els.sourceSummary.classList.add("hidden");
  els.localFolderInput.value = "";
  els.localFilesInput.value = "";
  updateStepIndicators();
}

// Tab 1: Public Drive Folder Link
async function loadPublicDriveFolder() {
  const raw = els.driveFolderInput.value.trim();
  const folderId = extractFolderId(raw);
  if (!folderId) {
    showToast("Please enter a valid Google Drive folder link or ID.", "warning");
    els.driveFolderInput.focus();
    return;
  }

  if (!state.settings.apiKey && !state.hasLocalProxy) {
    showToast("Please add a Google API Key in Settings first.", "warning");
    openSettingsModal();
    return;
  }

  saveSettings({ lastFolderUrl: raw });
  els.loadDriveLinkBtn.disabled = true;
  els.loadDriveLinkBtn.textContent = "Loading...";

  try {
    const items = await listDriveImages({
      folderId,
      recursive: els.recursiveLinkCheck.checked,
      apiKey: state.settings.apiKey,
      onProgress: (found, folders) => {
        els.loadDriveLinkBtn.textContent = `Found ${found}...`;
      }
    });

    if (items.length === 0) {
      showToast("No images found in this folder. Verify the folder is shared publicly.", "warning");
      clearSource();
    } else {
      setSourceItems(items, "Google Drive Folder");
      showToast(`Loaded ${items.length} photos from Google Drive`, "success");
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || "Could not load Google Drive folder.", "error", 5200);
  } finally {
    els.loadDriveLinkBtn.disabled = false;
    els.loadDriveLinkBtn.textContent = "Load";
  }
}

// Tab 2: Personal Google Drive OAuth
async function signInGoogleDrive() {
  if (!state.settings.clientId) {
    showToast("Please add your OAuth Client ID in Settings first.", "warning");
    openSettingsModal();
    return;
  }

  els.googleSignInBtn.disabled = true;
  try {
    const token = await requestGoogleAccessToken(state.settings.clientId);
    state.oauthToken = token;

    const email = await fetchGoogleUserEmail(token);
    els.oauthUserEmail.textContent = email;
    els.oauthSignedOutView.classList.add("hidden");
    els.oauthSignedInView.classList.remove("hidden");
    showToast("Google Drive connected!", "success");

    // Populate folder dropdown
    els.oauthFolderSelect.innerHTML = `<option value="ALL">All Photos in My Drive (Recommended)</option>`;
    const folders = await listUserFolders(token);
    for (const f of folders) {
      const opt = document.createElement("option");
      opt.value = f.id;
      opt.textContent = f.name;
      els.oauthFolderSelect.appendChild(opt);
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || "Google Sign-In failed.", "error", 5000);
  } finally {
    els.googleSignInBtn.disabled = false;
  }
}

function signOutGoogleDrive() {
  if (state.oauthToken && window.google?.accounts?.oauth2) {
    try {
      window.google.accounts.oauth2.revoke(state.oauthToken);
    } catch {
      // Ignore revoke errors
    }
  }
  state.oauthToken = "";
  els.oauthSignedInView.classList.add("hidden");
  els.oauthSignedOutView.classList.remove("hidden");
  clearSource();
  showToast("Google Drive signed out.");
}

async function loadOauthDrivePhotos() {
  if (!state.oauthToken) {
    showToast("Please sign in to Google Drive first.", "warning");
    return;
  }
  const folderId = els.oauthFolderSelect.value || "ALL";
  els.loadOauthPhotosBtn.disabled = true;
  els.loadOauthPhotosBtn.textContent = "Loading...";

  try {
    const items = await listDriveImages({
      folderId,
      recursive: els.recursiveOauthCheck.checked,
      accessToken: state.oauthToken,
      onProgress: (found) => {
        els.loadOauthPhotosBtn.textContent = `Found ${found}...`;
      }
    });

    if (items.length === 0) {
      showToast("No images found in this location.", "warning");
      clearSource();
    } else {
      const selectedLabel = folderId === "ALL"
        ? "My Google Drive"
        : els.oauthFolderSelect.options[els.oauthFolderSelect.selectedIndex]?.text || "Drive Folder";
      setSourceItems(items, selectedLabel);
      showToast(`Loaded ${items.length} photos`, "success");
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || "Failed to load Drive photos.", "error", 5000);
  } finally {
    els.loadOauthPhotosBtn.disabled = false;
    els.loadOauthPhotosBtn.textContent = "Load";
  }
}

// Tab 3: Local Files / Folder
function handleLocalFiles(fileList) {
  const imageFiles = Array.from(fileList || []).filter((f) => f.type.startsWith("image/"));
  if (imageFiles.length === 0) {
    showToast("No image files found. Choose a JPG, PNG, or WEBP folder.", "warning");
    return;
  }

  const items = imageFiles.map((file, idx) => ({
    id: `local-${idx}-${file.name}-${file.size}-${file.lastModified}`,
    cacheKey: `local:${file.name}:${file.size}:${file.lastModified}`,
    source: "local",
    name: file.name,
    mimeType: file.type,
    size: file.size,
    modifiedTime: file.lastModified || 0,
    file
  }));

  setSourceItems(items, "Local Folder");
  showToast(`${items.length} local photos ready to scan!`, "success");
}

// ---------- Step 3: Face Scanning Loop ----------
async function fetchItemBlob(item, forDownload = false) {
  if (item.source === "local") return item.file;
  return forDownload ? fetchDriveFullBlob(item) : fetchDriveScanBlob(item);
}

async function startScan() {
  if (state.isScanning) return;
  const targetFace = state.selfieFaces[state.selectedFaceIndex];
  if (!targetFace) {
    showToast("Please upload your selfie first.", "warning");
    return;
  }
  if (state.sourceItems.length === 0) {
    showToast("Please load a Drive folder or local photos first.", "warning");
    return;
  }

  const threshold = parseFloat(els.sensitivitySlider.value);

  // Reset results
  revokeAllMatchUrls();
  state.matches = [];
  state.selectedMatchIds.clear();
  state.isScanning = true;
  state.cancelRequested = false;

  els.galleryGrid.innerHTML = "";
  els.emptyResultsState.classList.add("hidden");
  els.resultsSection.classList.remove("hidden");
  els.progressSection.classList.remove("hidden");
  els.startScanBtn.classList.add("hidden");
  els.stopScanBtn.classList.remove("hidden");
  els.progressTitle.textContent = "Scanning photos for your face...";
  els.progressSub.textContent = "Preparing AI engine...";
  els.statScanned.textContent = `0/${state.sourceItems.length}`;
  els.statMatched.textContent = "0";
  els.statCached.textContent = "0";
  updateProgressBar(0);
  updateResultsToolbar();

  els.progressSection.scrollIntoView({ behavior: "smooth", block: "nearest" });

  try {
    await ensureModelsLoaded();

    const total = state.sourceItems.length;
    let scanned = 0;
    let cachedHits = 0;
    let errors = 0;

    // Prefetch up to 3 uncached images ahead in parallel for fast Drive scanning
    const PREFETCH_AHEAD = 4;
    const blobPromises = new Map();
    const queuePrefetch = (startIdx) => {
      for (let j = startIdx; j < Math.min(total, startIdx + PREFETCH_AHEAD); j++) {
        const it = state.sourceItems[j];
        if (!blobPromises.has(it.id)) {
          const p = fetchItemBlob(it, false).catch((e) => ({ __error: e }));
          blobPromises.set(it.id, p);
        }
      }
    };

    for (let i = 0; i < total; i++) {
      if (state.cancelRequested) break;
      const item = state.sourceItems[i];
      queuePrefetch(i);

      els.progressSub.textContent = `Checking: ${item.name}`;

      try {
        // 1) Check IndexedDB descriptor cache first
        let faces = await getCachedFaces(item.cacheKey);
        let previewBlob = null;

        if (faces) {
          cachedHits++;
          blobPromises.delete(item.id);
        } else {
          // 2) Await prefetched image & run AI face detection
          const prefetched = await blobPromises.get(item.id);
          blobPromises.delete(item.id);
          if (prefetched?.__error) throw prefetched.__error;
          previewBlob = prefetched;

          const thumbUrl = URL.createObjectURL(previewBlob);
          els.scanningThumb.src = thumbUrl;

          const { canvas } = await blobToScaledCanvas(previewBlob);
          const detected = await detectAllFacesWithDescriptors(canvas, 0.58, 40);
          faces = detected.map((f) => ({ box: f.box, descriptor: f.descriptor }));
          await setCachedFaces(item.cacheKey, faces);

          // Keep thumbnail URL only if we have a match below
          const match = findBestFaceMatch(targetFace.descriptor, faces, threshold);
          if (match) {
            trackObjectUrl(thumbUrl);
            addMatch({ item, ...match, previewUrl: thumbUrl });
          } else {
            URL.revokeObjectURL(thumbUrl);
          }

          scanned++;
          updateScanStats(scanned, total, cachedHits);
          continue;
        }

        // If served from cache, check match now
        const match = findBestFaceMatch(targetFace.descriptor, faces, threshold);
        if (match) {
          const blob = previewBlob || (await fetchItemBlob(item, false));
          const previewUrl = trackObjectUrl(URL.createObjectURL(blob));
          els.scanningThumb.src = previewUrl;
          addMatch({ item, ...match, previewUrl });
        }
      } catch (err) {
        errors++;
        console.warn(`Skipped ${item.name}:`, err);
      }

      scanned++;
      updateScanStats(scanned, total, cachedHits);
      // Yield to browser UI thread between photos
      await new Promise((r) => setTimeout(r, 0));
    }

    if (state.cancelRequested) {
      els.progressTitle.textContent = `Scan stopped — ${state.matches.length} photos found`;
      showToast("Scan cancelled by user.", "warning");
    } else {
      els.progressTitle.textContent = `Scan complete! Found ${state.matches.length} matching photo${state.matches.length === 1 ? "" : "s"}`;
      if (state.matches.length > 0) {
        showToast(`Found ${state.matches.length} matching photos`, "success");
      } else {
        showToast("No matching photos found. Try setting sensitivity to Broad.", "warning");
      }
      if (errors > 0) {
        showToast(`Skipped ${errors} file(s) (corrupted or restricted).`, "warning");
      }
    }
    els.progressSub.textContent = `Checked ${scanned} of ${total} photos (${cachedHits} from instant cache)`;
    els.emptyResultsState.classList.toggle("hidden", state.matches.length > 0);
    renderGallery();
  } catch (err) {
    console.error(err);
    els.progressTitle.textContent = "Scan error";
    els.progressSub.textContent = err.message || "Something went wrong";
    showToast(err.message || "Scan failed", "error", 5000);
  } finally {
    state.isScanning = false;
    els.startScanBtn.classList.remove("hidden");
    els.stopScanBtn.classList.add("hidden");
    updateStepIndicators();
  }
}

function updateScanStats(scanned, total, cachedHits) {
  els.statScanned.textContent = `${scanned}/${total}`;
  els.statMatched.textContent = String(state.matches.length);
  els.statCached.textContent = String(cachedHits);
  const pct = total > 0 ? Math.round((scanned / total) * 100) : 0;
  updateProgressBar(pct);
}

function updateProgressBar(pct) {
  els.progressBarFill.style.width = `${pct}%`;
  els.progressBarTrack.setAttribute("aria-valuenow", String(pct));
}

function addMatch(matchObj) {
  state.matches.push(matchObj);
  els.statMatched.textContent = String(state.matches.length);
  renderGallery();
}

// ---------- Results Gallery & Sorting ----------
function getSortedMatches() {
  const arr = [...state.matches];
  const sortMode = els.sortSelect.value;
  if (sortMode === "score-desc") {
    arr.sort((a, b) => a.distance - b.distance);
  } else if (sortMode === "name-asc") {
    arr.sort((a, b) => a.item.name.localeCompare(b.item.name));
  } else if (sortMode === "date-desc") {
    arr.sort((a, b) => (b.item.modifiedTime || 0) - (a.item.modifiedTime || 0));
  }
  return arr;
}

function getBadgeTone(percent) {
  if (percent >= 80) return "";
  if (percent >= 65) return "medium";
  return "low";
}

function updateResultsToolbar() {
  const total = state.matches.length;
  const selCount = state.selectedMatchIds.size;

  els.resultsCountPill.textContent = `${total} photo${total === 1 ? "" : "s"}`;
  els.downloadAllBtn.disabled = total === 0;
  els.selectAllBtn.disabled = total === 0;
  els.selectAllBtn.textContent = total > 0 && selCount === total ? "Clear Selection" : "Select All";

  if (selCount > 0) {
    els.downloadSelectedBtn.classList.remove("hidden");
    els.downloadSelectedLabel.textContent = `Download Selected (${selCount})`;
  } else {
    els.downloadSelectedBtn.classList.add("hidden");
  }
}

function renderGallery() {
  const sorted = getSortedMatches();
  els.galleryGrid.innerHTML = "";

  sorted.forEach((m, displayIndex) => {
    const card = document.createElement("article");
    const isSelected = state.selectedMatchIds.has(m.item.id);
    card.className = `photo-card ${isSelected ? "selected" : ""}`;

    const thumbBox = document.createElement("div");
    thumbBox.className = "photo-thumb-box";
    thumbBox.addEventListener("click", (e) => {
      if (e.target.closest(".photo-select-wrap")) return;
      openLightbox(displayIndex);
    });

    const img = document.createElement("img");
    img.src = m.previewUrl;
    img.alt = m.item.name;
    img.loading = "lazy";

    const selectWrap = document.createElement("label");
    selectWrap.className = "photo-select-wrap";
    selectWrap.title = "Select photo";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = isSelected;
    checkbox.setAttribute("aria-label", `Select ${m.item.name}`);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) state.selectedMatchIds.add(m.item.id);
      else state.selectedMatchIds.delete(m.item.id);
      card.classList.toggle("selected", checkbox.checked);
      updateResultsToolbar();
    });
    selectWrap.appendChild(checkbox);

    const badge = document.createElement("span");
    badge.className = `match-badge ${getBadgeTone(m.percent)}`;
    badge.textContent = `${m.percent}% Match`;

    thumbBox.append(img, selectWrap, badge);

    const footer = document.createElement("div");
    footer.className = "photo-card-footer";

    const meta = document.createElement("div");
    meta.className = "photo-meta";
    const nameEl = document.createElement("div");
    nameEl.className = "photo-name";
    nameEl.textContent = m.item.name;
    nameEl.title = m.item.name;
    const subEl = document.createElement("div");
    subEl.className = "photo-sub";
    subEl.textContent = formatBytes(m.item.size) || (m.item.source === "drive" ? "Google Drive" : "Local");
    meta.append(nameEl, subEl);

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "photo-dl-btn";
    dlBtn.title = `Download ${m.item.name}`;
    dlBtn.setAttribute("aria-label", `Download ${m.item.name}`);
    dlBtn.innerHTML = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
    dlBtn.addEventListener("click", () => downloadSingleMatch(m, dlBtn));

    footer.append(meta, dlBtn);
    card.append(thumbBox, footer);
    els.galleryGrid.appendChild(card);
  });

  updateResultsToolbar();
}

// ---------- Downloads (Single & Bulk ZIP) ----------
async function downloadSingleMatch(match, btnEl) {
  if (btnEl) btnEl.disabled = true;
  try {
    const blob = await fetchItemBlob(match.item, true);
    triggerDownload(blob, match.item.name);
    showToast(`Downloaded ${match.item.name}`, "success", 2400);
  } catch (err) {
    showToast(err.message || "Download failed.", "error");
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

async function downloadMatchesAsZip(items, buttonEl, labelEl, defaultLabel) {
  if (items.length === 0) return;

  if (items.length === 1) {
    await downloadSingleMatch(items[0]);
    return;
  }

  if (!window.JSZip) {
    showToast("ZIP library failed to load — please download individually.", "error");
    return;
  }

  buttonEl.disabled = true;
  try {
    const zip = new window.JSZip();
    const usedNames = new Set();

    for (let i = 0; i < items.length; i++) {
      const m = items[i];
      labelEl.textContent = `Packing ${i + 1}/${items.length}...`;

      const blob = await fetchItemBlob(m.item, true);
      let fileName = sanitizeFilename(m.item.name);
      if (usedNames.has(fileName.toLowerCase())) {
        const dot = fileName.lastIndexOf(".");
        const base = dot > 0 ? fileName.slice(0, dot) : fileName;
        const ext = dot > 0 ? fileName.slice(dot) : ".jpg";
        let counter = 2;
        while (usedNames.has(`${base}_${counter}${ext}`.toLowerCase())) counter++;
        fileName = `${base}_${counter}${ext}`;
      }
      usedNames.add(fileName.toLowerCase());
      zip.file(fileName, blob);
    }

    labelEl.textContent = "Creating ZIP...";
    const zipBlob = await zip.generateAsync({ type: "blob" });
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(zipBlob, `My-DriveFace-Photos-${stamp}.zip`);
    showToast(`Downloaded ${items.length} photos as ZIP`, "success");
  } catch (err) {
    console.error(err);
    showToast(err.message || "ZIP download failed.", "error");
  } finally {
    buttonEl.disabled = false;
    labelEl.textContent = defaultLabel;
  }
}

// ---------- Lightbox Viewer ----------
function openLightbox(sortedIndex) {
  const sorted = getSortedMatches();
  if (sorted.length === 0) return;
  state.lightboxIndex = (sortedIndex + sorted.length) % sorted.length;
  updateLightboxView();
  els.lightboxModal.classList.remove("hidden");
}

function closeLightbox() {
  els.lightboxModal.classList.add("hidden");
  state.lightboxIndex = -1;
}

function updateLightboxView() {
  const sorted = getSortedMatches();
  const match = sorted[state.lightboxIndex];
  if (!match) return;

  els.lightboxTitle.textContent = match.item.name;
  els.lightboxMatchBadge.textContent = `${match.percent}% Match`;
  els.lightboxMatchBadge.className = `match-badge ${getBadgeTone(match.percent)}`;
  els.lightboxFooter.textContent = `${state.lightboxIndex + 1} of ${sorted.length}`;

  els.lightboxImg.onload = () => drawLightboxBox(match);
  els.lightboxImg.src = match.previewUrl;
  els.lightboxImg.alt = match.item.name;
  if (els.lightboxImg.complete) drawLightboxBox(match);
}

function drawLightboxBox(match) {
  const img = els.lightboxImg;
  const overlay = els.lightboxOverlay;
  const w = img.clientWidth;
  const h = img.clientHeight;
  overlay.width = w;
  overlay.height = h;
  const ctx = overlay.getContext("2d");
  ctx.clearRect(0, 0, w, h);

  if (!els.toggleFaceBoxCheck.checked || !match?.box) return;

  ctx.lineWidth = 3;
  ctx.strokeStyle = "#10B981";
  ctx.fillStyle = "rgba(16, 185, 129, 0.12)";
  const bx = match.box.x * w;
  const by = match.box.y * h;
  const bw = match.box.w * w;
  const bh = match.box.h * h;
  ctx.beginPath();
  ctx.roundRect(bx, by, bw, bh, 8);
  ctx.fill();
  ctx.stroke();
}

// ---------- Settings Modal ----------
function openSettingsModal() {
  els.apiKeyInput.value = state.settings.apiKey;
  els.clientIdInput.value = state.settings.clientId;
  els.includeKeyInLinkCheck.checked = state.settings.includeKeyInLink !== false;
  els.currentOriginCode.textContent = window.location.origin;
  els.settingsModal.classList.remove("hidden");
}

function closeSettingsModal() {
  els.settingsModal.classList.add("hidden");
}

function handleSaveSettings() {
  state.settings = saveSettings({
    apiKey: els.apiKeyInput.value.trim(),
    clientId: els.clientIdInput.value.trim(),
    includeKeyInLink: els.includeKeyInLinkCheck.checked
  });
  updateCredentialBanners();
  renderClientsDashboard();
  closeSettingsModal();
  showToast("Settings saved!", "success");
}

// ---------- Wire Event Listeners ----------
function bindEvents() {
  // Theme
  applyTheme(state.settings.theme);
  els.themeToggleBtn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  // Restore last Drive folder link if saved
  if (state.settings.lastFolderUrl) {
    els.driveFolderInput.value = state.settings.lastFolderUrl;
  }
  updateCredentialBanners();

  // Selfie upload
  els.selfieDropzone.addEventListener("click", () => els.selfieInput.click());
  els.selfieDropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      els.selfieInput.click();
    }
  });
  els.browseSelfieBtn.addEventListener("click", () => els.selfieInput.click());
  els.selfieInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleSelfieFile(file);
  });
  els.clearSelfieBtn.addEventListener("click", clearSelfie);

  // Drag & drop selfie
  ["dragenter", "dragover"].forEach((evt) => {
    els.selfieDropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.selfieDropzone.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    els.selfieDropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.selfieDropzone.classList.remove("dragover");
    });
  });
  els.selfieDropzone.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) handleSelfieFile(file);
  });

  // Camera
  els.openCameraBtn.addEventListener("click", openCamera);
  els.closeCameraBtn.addEventListener("click", closeCamera);
  els.cancelCameraBtn.addEventListener("click", closeCamera);
  els.capturePhotoBtn.addEventListener("click", captureCameraFrame);

  // Tabs
  els.tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Public Drive Link
  els.loadDriveLinkBtn.addEventListener("click", loadPublicDriveFolder);
  els.driveFolderInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") loadPublicDriveFolder();
  });

  // OAuth Drive
  els.googleSignInBtn.addEventListener("click", signInGoogleDrive);
  els.googleSignOutBtn.addEventListener("click", signOutGoogleDrive);
  els.loadOauthPhotosBtn.addEventListener("click", loadOauthDrivePhotos);

  // Local folder/files
  els.pickLocalFolderBtn.addEventListener("click", () => els.localFolderInput.click());
  els.pickLocalFilesBtn.addEventListener("click", () => els.localFilesInput.click());
  els.localDropzone.addEventListener("click", (e) => {
    if (e.target.closest("button")) return;
    els.localFilesInput.click();
  });
  els.localFolderInput.addEventListener("change", (e) => handleLocalFiles(e.target.files));
  els.localFilesInput.addEventListener("change", (e) => handleLocalFiles(e.target.files));

  ["dragenter", "dragover"].forEach((evt) => {
    els.localDropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.localDropzone.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    els.localDropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.localDropzone.classList.remove("dragover");
    });
  });
  els.localDropzone.addEventListener("drop", (e) => {
    handleLocalFiles(e.dataTransfer?.files);
  });

  els.clearSourceBtn.addEventListener("click", clearSource);

  // Sensitivity
  const syncSensitivityLabel = () => {
    const val = parseFloat(els.sensitivitySlider.value);
    els.sensitivityLabel.textContent = getSensitivityLabel(val);
  };
  els.sensitivitySlider.addEventListener("input", syncSensitivityLabel);
  syncSensitivityLabel();

  // Scan controls
  els.startScanBtn.addEventListener("click", startScan);
  els.stopScanBtn.addEventListener("click", () => {
    state.cancelRequested = true;
    els.stopScanBtn.disabled = true;
    setTimeout(() => { els.stopScanBtn.disabled = false; }, 600);
  });

  // Results toolbar
  els.sortSelect.addEventListener("change", renderGallery);
  els.selectAllBtn.addEventListener("click", () => {
    if (state.selectedMatchIds.size === state.matches.length) {
      state.selectedMatchIds.clear();
    } else {
      state.matches.forEach((m) => state.selectedMatchIds.add(m.item.id));
    }
    renderGallery();
  });
  els.downloadSelectedBtn.addEventListener("click", () => {
    const items = state.matches.filter((m) => state.selectedMatchIds.has(m.item.id));
    downloadMatchesAsZip(
      items,
      els.downloadSelectedBtn,
      els.downloadSelectedLabel,
      `Download Selected (${items.length})`
    );
  });
  els.downloadAllBtn.addEventListener("click", () => {
    downloadMatchesAsZip(
      getSortedMatches(),
      els.downloadAllBtn,
      els.downloadAllLabel,
      "Download All (ZIP)"
    );
  });
  els.retryBroadBtn.addEventListener("click", () => {
    els.sensitivitySlider.value = "0.48";
    syncSensitivityLabel();
    startScan();
  });

  // Lightbox
  els.closeLightboxBtn.addEventListener("click", closeLightbox);
  els.lightboxPrevBtn.addEventListener("click", () => openLightbox(state.lightboxIndex - 1));
  els.lightboxNextBtn.addEventListener("click", () => openLightbox(state.lightboxIndex + 1));
  els.toggleFaceBoxCheck.addEventListener("change", () => {
    const match = getSortedMatches()[state.lightboxIndex];
    drawLightboxBox(match);
  });
  els.lightboxDownloadBtn.addEventListener("click", () => {
    const match = getSortedMatches()[state.lightboxIndex];
    if (match) downloadSingleMatch(match, els.lightboxDownloadBtn);
  });
  els.lightboxModal.addEventListener("click", (e) => {
    if (e.target === els.lightboxModal) closeLightbox();
  });

  // Settings Modal
  els.openSettingsBtn.addEventListener("click", openSettingsModal);
  els.bannerOpenSettingsBtn.addEventListener("click", openSettingsModal);
  els.bannerClientSettingsBtn.addEventListener("click", openSettingsModal);
  els.closeSettingsBtn.addEventListener("click", closeSettingsModal);
  els.cancelSettingsBtn.addEventListener("click", closeSettingsModal);
  els.saveSettingsBtn.addEventListener("click", handleSaveSettings);
  els.resetSettingsBtn.addEventListener("click", () => {
    els.apiKeyInput.value = "";
    els.clientIdInput.value = "";
    state.settings = saveSettings({ apiKey: "", clientId: "" });
    updateCredentialBanners();
    showToast("Saved keys cleared.");
  });
  els.copyOriginBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      showToast("Origin URL copied!", "success", 2000);
    } catch {
      showToast("Copy manually from the box above.", "warning");
    }
  });
  els.settingsModal.addEventListener("click", (e) => {
    if (e.target === els.settingsModal) closeSettingsModal();
  });

  // Clear Cache
  els.clearCacheBtn.addEventListener("click", async () => {
    const ok = await clearFaceCache();
    showToast(ok ? "Face scan cache cleared." : "Could not clear cache.", ok ? "success" : "warning");
  });

  // Global keyboard navigation
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!els.lightboxModal.classList.contains("hidden")) closeLightbox();
      else if (!els.cameraModal.classList.contains("hidden")) closeCamera();
      else if (!els.clientModal.classList.contains("hidden")) closeClientModal();
      else if (!els.bulkAddModal.classList.contains("hidden")) closeBulkAddModal();
      else if (!els.settingsModal.classList.contains("hidden")) closeSettingsModal();
    } else if (!els.lightboxModal.classList.contains("hidden")) {
      if (e.key === "ArrowLeft") openLightbox(state.lightboxIndex - 1);
      if (e.key === "ArrowRight") openLightbox(state.lightboxIndex + 1);
    }
  });

  // Studio Navigation & Client Drive Management
  els.navClientsBtn.addEventListener("click", () => switchMainView("studio"));
  els.navQuickScanBtn.addEventListener("click", () => switchMainView("scan"));
  els.studioOpenSettingsBtn.addEventListener("click", openSettingsModal);

  els.openAddClientBtn.addEventListener("click", () => openClientModal(null));
  els.emptyAddClientBtn.addEventListener("click", () => openClientModal(null));
  els.closeClientModalBtn.addEventListener("click", closeClientModal);
  els.cancelClientModalBtn.addEventListener("click", closeClientModal);
  els.saveClientBtn.addEventListener("click", handleSaveClient);
  els.clientModal.addEventListener("click", (e) => {
    if (e.target === els.clientModal) closeClientModal();
  });

  els.openBulkAddBtn.addEventListener("click", openBulkAddModal);
  els.emptyBulkAddBtn.addEventListener("click", openBulkAddModal);
  els.closeBulkAddBtn.addEventListener("click", closeBulkAddModal);
  els.cancelBulkAddBtn.addEventListener("click", closeBulkAddModal);
  els.bulkClientsTextarea.addEventListener("input", updateBulkPreview);
  els.submitBulkAddBtn.addEventListener("click", handleBulkAddSubmit);
  els.bulkAddModal.addEventListener("click", (e) => {
    if (e.target === els.bulkAddModal) closeBulkAddModal();
  });

  els.copyAllLinksBtn.addEventListener("click", copyAllClientLinks);
  els.exportClientsBtn.addEventListener("click", exportClientsBackup);
  els.importClientsBtn.addEventListener("click", () => els.importClientsInput.click());
  els.importClientsInput.addEventListener("change", (e) => importClientsBackup(e.target.files?.[0]));

  window.addEventListener("resize", () => {
    if (!els.lightboxModal.classList.contains("hidden")) {
      drawLightboxBox(getSortedMatches()[state.lightboxIndex]);
    }
  });

  updateStepIndicators();

  async function refreshSharedClients(isInitial = false) {
    if (!state.hasLocalProxy) return;
    try {
      let remoteClients;
      if (isInitial && !isLocalMigrationDone() && state.clients.length > 0) {
        // One-time merge: upload any pre-existing clients from this phone/PC
        remoteClients = await syncLocalClientsToServer(state.clients);
        markLocalMigrationDone();
      } else {
        remoteClients = await fetchSharedClients();
        if (isInitial) markLocalMigrationDone();
      }
      const changed = JSON.stringify(remoteClients) !== JSON.stringify(state.clients);
      state.clients = remoteClients;
      saveClients(state.clients);
      if (changed && !state.activeClientPortal) {
        renderClientsDashboard();
      }
    } catch (err) {
      console.warn("Shared client refresh failed:", err);
    }
  }

  const loaderStartedAt = performance.now();
  const hideAppLoader = (minDisplayMs = 480) => {
    const loader = document.getElementById("appLoader");
    const elapsed = performance.now() - loaderStartedAt;
    const delay = Math.max(0, minDisplayMs - elapsed);
    setTimeout(() => {
      document.body.classList.add("app-ready");
      if (loader) loader.classList.add("is-hidden");
    }, delay);
  };

  // Detect proxy / backend before rendering banners or loading client Drive
  detectLocalProxy().then(async (hasProxy) => {
    state.hasLocalProxy = hasProxy;
    updateCredentialBanners();

    const adminLoginModal = document.getElementById("adminLoginModal");
    const adminLoginForm = document.getElementById("adminLoginForm");
    const adminPasswordInput = document.getElementById("adminPasswordInput");
    const adminLoginError = document.getElementById("adminLoginError");
    const adminLogoutBtn = document.getElementById("adminLogoutBtn");

    let activePortal = parseActiveClientFromUrl(state.clients);
    if (activePortal?.missing && hasProxy && activePortal.eventId) {
      const remoteClient = await fetchSharedClientById(activePortal.eventId);
      if (remoteClient) {
        activePortal = { client: remoteClient, apiKey: "", isPreview: activePortal.isPreview };
      }
    }

    const unlockAndStartStudio = async () => {
      if (hasProxy) {
        const loaderStatus = document.getElementById("loaderStatus");
        if (loaderStatus) loaderStatus.textContent = "Syncing client galleries...";
        await refreshSharedClients(true);
      }
      renderClientsDashboard();
      switchMainView("studio");
      hideAppLoader(420);
    };

    if (hasProxy && !activePortal) {
      const auth = await fetchAuthStatus();
      if (auth?.authRequired && !auth?.authenticated) {
        hideAppLoader(350);
        if (adminLoginModal) adminLoginModal.classList.remove("hidden");
        if (adminPasswordInput) adminPasswordInput.focus();
        if (adminLoginForm && !adminLoginForm.dataset.bound) {
          adminLoginForm.dataset.bound = "1";
          adminLoginForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            adminLoginError.classList.add("hidden");
            try {
              await loginAdmin(adminPasswordInput.value);
              adminPasswordInput.value = "";
              adminLoginModal.classList.add("hidden");
              if (adminLogoutBtn) adminLogoutBtn.classList.remove("hidden");
              await unlockAndStartStudio();
            } catch (err) {
              adminLoginError.textContent = err.message || "Incorrect password.";
              adminLoginError.classList.remove("hidden");
            }
          });
        }
        return;
      }
      if (auth?.authRequired && auth?.authenticated && adminLogoutBtn) {
        adminLogoutBtn.classList.remove("hidden");
      }
      await refreshSharedClients(true);
    }

    if (adminLogoutBtn && !adminLogoutBtn.dataset.bound) {
      adminLogoutBtn.dataset.bound = "1";
      adminLogoutBtn.addEventListener("click", async () => {
        await logoutAdmin();
        window.location.reload();
      });
    }

    // keep variable in scope for lines below
    if (activePortal) {
      const loaderBrand = document.getElementById("loaderBrand");
      const loaderStatus = document.getElementById("loaderStatus");
      if (loaderBrand && activePortal.client?.name) {
        loaderBrand.textContent = activePortal.client.name;
      }
      if (loaderStatus) loaderStatus.textContent = "Opening event gallery...";
      initClientPortalMode(activePortal);
      hideAppLoader(520);
    } else {
      renderClientsDashboard();
      switchMainView("studio");
      hideAppLoader(480);

      if (hasProxy) {
        const safeRefresh = () => {
          if (state.activeView !== "studio") return;
          if (!els.clientModal.classList.contains("hidden")) return;
          if (!els.bulkAddModal.classList.contains("hidden")) return;
          refreshSharedClients(false);
        };
        window.addEventListener("focus", safeRefresh);
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") safeRefresh();
        });
        setInterval(safeRefresh, 20000);
      }
    }
  });
}

bindEvents();
