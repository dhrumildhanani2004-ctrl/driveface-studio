// In-browser AI face detection & recognition engine using @vladmandic/face-api

import { MODEL_URLS, MAX_SCAN_DIMENSION } from "./config.js";

let loadPromise = null;
let isLoaded = false;

function waitForFaceApi(timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (window.faceapi) {
      resolve(window.faceapi);
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => {
      if (window.faceapi) {
        clearInterval(timer);
        resolve(window.faceapi);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error("AI library failed to load. Check your internet connection and refresh."));
      }
    }, 100);
  });
}

export function isModelReady() {
  return isLoaded;
}

export async function loadModels(onProgress) {
  if (isLoaded) return window.faceapi;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    onProgress?.("Loading AI engine...");
    const faceapi = await waitForFaceApi();

    let lastError = null;
    for (const url of MODEL_URLS) {
      try {
        onProgress?.("Loading face detector (1/3)...");
        await faceapi.nets.ssdMobilenetv1.loadFromUri(url);

        onProgress?.("Loading facial landmarks (2/3)...");
        await faceapi.nets.faceLandmark68Net.loadFromUri(url);

        onProgress?.("Loading recognition model (3/3)...");
        await faceapi.nets.faceRecognitionNet.loadFromUri(url);

        isLoaded = true;
        onProgress?.("AI Ready");
        return faceapi;
      } catch (err) {
        lastError = err;
        console.warn(`Failed loading face models from ${url}`, err);
      }
    }

    loadPromise = null;
    throw new Error(
      `Face recognition models failed to load. (${lastError?.message || "Network error"})`
    );
  })();

  return loadPromise;
}

/**
 * Loads a Blob/File into an HTMLImageElement, scaled onto a Canvas for consistent detection.
 */
export async function blobToScaledCanvas(blob, maxDim = MAX_SCAN_DIMENSION) {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image"));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) throw new Error("Invalid image dimensions");

    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    const width = Math.max(1, Math.round(natW * scale));
    const height = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: false });
    ctx.drawImage(img, 0, 0, width, height);

    return { canvas, width, height, naturalWidth: natW, naturalHeight: natH };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Detects all faces in a canvas and returns normalized bounding boxes + 128-d descriptors.
 */
export async function detectAllFacesWithDescriptors(canvas, minConfidence = 0.58, minFacePx = 40) {
  const faceapi = await loadModels();
  const options = new faceapi.SsdMobilenetv1Options({ minConfidence });
  const detections = await faceapi
    .detectAllFaces(canvas, options)
    .withFaceLandmarks()
    .withFaceDescriptors();

  const w = canvas.width;
  const h = canvas.height;

  return detections
    .filter((d) => d.detection.box.width >= minFacePx && d.detection.box.height >= minFacePx)
    .map((d) => ({
      box: {
        x: Math.max(0, d.detection.box.x / w),
        y: Math.max(0, d.detection.box.y / h),
        w: Math.min(1, d.detection.box.width / w),
        h: Math.min(1, d.detection.box.height / h)
      },
      score: d.detection.score,
      descriptor: d.descriptor // Float32Array(128)
    }))
    .sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h);
}

/**
 * Crops a face thumbnail data URL from a canvas using a normalized box.
 */
export function cropFaceThumbnail(canvas, normBox, size = 72) {
  const pad = 0.25;
  const sx = Math.max(0, (normBox.x - normBox.w * pad) * canvas.width);
  const sy = Math.max(0, (normBox.y - normBox.h * pad) * canvas.height);
  const sw = Math.min(canvas.width - sx, normBox.w * (1 + pad * 2) * canvas.width);
  const sh = Math.min(canvas.height - sy, normBox.h * (1 + pad * 2) * canvas.height);

  const out = document.createElement("canvas");
  out.width = size;
  out.height = size;
  const ctx = out.getContext("2d");
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, size, size);
  return out.toDataURL("image/jpeg", 0.82);
}

/**
 * Euclidean distance between two 128-d face descriptors.
 */
export function faceDistance(d1, d2) {
  let sum = 0;
  for (let i = 0; i < d1.length; i++) {
    const diff = d1[i] - d2[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

/**
 * Converts Euclidean distance (typically 0.20..0.70 for matches) into an intuitive % score.
 */
export function distanceToPercent(distance) {
  // Honest calibration for ResNet-34 128-d face distance
  if (distance <= 0.28) return Math.min(99, Math.round(100 - distance * 14));
  if (distance <= 0.42) return Math.round(96 - (distance - 0.28) * 100);
  if (distance <= 0.52) return Math.round(82 - (distance - 0.42) * 220);
  return Math.max(5, Math.round(60 - (distance - 0.52) * 150));
}

/**
 * Finds the closest matching face in a list of detected faces against reference descriptor(s).
 */
export function findBestFaceMatch(targetDescriptor, detectedFaces, threshold) {
  let best = null;
  for (const face of detectedFaces) {
    const distance = faceDistance(targetDescriptor, face.descriptor);
    if (distance <= threshold && (!best || distance < best.distance)) {
      best = {
        distance,
        percent: distanceToPercent(distance),
        box: face.box
      };
    }
  }
  return best;
}
