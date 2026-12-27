/**
 * Zero-storage client-side profile image preparation helper.
 *
 * Accepts JPEG, PNG, or WebP files (up to 8 MB), center-crops & resizes
 * via an offscreen canvas to <= 320x320 WebP/JPEG (well within the server's
 * 180 KB magic-byte verified cap), and falls back cleanly in headless/test DOMs.
 */

export type AllowedAvatarMime = "image/jpeg" | "image/png" | "image/webp";

export interface PreparedAvatarImage {
  readonly mime_type: AllowedAvatarMime;
  readonly image_base64: string;
  readonly preview_data_url: string;
}

export type PreparedProfileAvatar = PreparedAvatarImage;

export const PROFILE_AVATAR_CHANGED_EVENT = "na-profile-avatar-changed";
const MAX_SOURCE_FILE_BYTES = 8 * 1024 * 1024;
const TARGET_MAX_DIMENSION = 320;
const ALLOWED_TYPES = new Set<string>(["image/jpeg", "image/png", "image/webp"]);

export function getNameInitials(name: string): string {
  const cleaned = (name.split("·")[0] ?? name)
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return "NA";
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  const last = parts[parts.length - 1] ?? first;
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

export function notifyProfileAvatarChanged(avatarDataUrl: string | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ avatarDataUrl: string | null }>(PROFILE_AVATAR_CHANGED_EVENT, {
      detail: { avatarDataUrl },
    }),
  );
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Unable to read image file."));
      }
    };
    reader.onerror = () => reject(new Error("Unable to read image file."));
    reader.readAsDataURL(blob);
  });
}

function parseDataUrl(dataUrl: string, fallbackMime: AllowedAvatarMime): PreparedAvatarImage {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) {
    throw new Error("Malformed image data URL.");
  }
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, "");
  const mimeMatch = header.match(/^data:([^;]+);base64$/i);
  const rawMime = mimeMatch?.[1]?.toLowerCase() ?? fallbackMime;
  const mime = (ALLOWED_TYPES.has(rawMime) ? rawMime : fallbackMime) as AllowedAvatarMime;
  return {
    mime_type: mime,
    image_base64: base64,
    preview_data_url: `data:${mime};base64,${base64}`,
  };
}

function resizeViaCanvas(
  dataUrl: string,
  sourceMime: AllowedAvatarMime,
): Promise<PreparedAvatarImage | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(null);
          return;
        }
        const side = Math.min(w, h);
        const sx = Math.max(0, Math.floor((w - side) / 2));
        const sy = Math.max(0, Math.floor((h - side) / 2));
        const outSize = Math.min(TARGET_MAX_DIMENSION, side);

        const canvas = document.createElement("canvas");
        canvas.width = outSize;
        canvas.height = outSize;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, sx, sy, side, side, 0, 0, outSize, outSize);

        let encoded = "";
        try {
          encoded = canvas.toDataURL("image/webp", 0.84);
        } catch {
          encoded = "";
        }
        if (!encoded.startsWith("data:image/webp")) {
          try {
            encoded = canvas.toDataURL(
              sourceMime === "image/png" ? "image/png" : "image/jpeg",
              0.84,
            );
          } catch {
            encoded = "";
          }
        }
        if (!encoded) {
          resolve(null);
          return;
        }
        resolve(parseDataUrl(encoded, sourceMime));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

export async function prepareProfileAvatarImage(file: File): Promise<PreparedAvatarImage> {
  if (!ALLOWED_TYPES.has(file.type)) {
    throw new Error("Please select a JPG, PNG, or WebP image file.");
  }
  if (file.size <= 0) {
    throw new Error("Selected image file is empty.");
  }
  if (file.size > MAX_SOURCE_FILE_BYTES) {
    throw new Error("Please choose an image smaller than 8 MB.");
  }

  const fallbackMime = file.type as AllowedAvatarMime;
  const rawDataUrl = await readBlobAsDataUrl(file);
  const resized = await resizeViaCanvas(rawDataUrl, fallbackMime);
  const finalImg = resized ?? parseDataUrl(rawDataUrl, fallbackMime);

  if (finalImg.image_base64.length > 246_000) {
    throw new Error("Processed image is still too large. Please pick a smaller image.");
  }
  return finalImg;
}
