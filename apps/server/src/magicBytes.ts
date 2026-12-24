/**
 * Strict Server-Side Magic-Byte File Inspector (DOC-05 / Security Gate).
 *
 * Allows ONLY verified PDF, JPEG, PNG, and WebP diagnostic reports up to 10 MB.
 * Rejects disguised SVG, HTML, XML, JavaScript, Windows PE (.exe), ELF, Mach-O, and ZIP payloads
 * even when uploaded with spoofed Content-Type headers or filenames.
 */

export const ALLOWED_REPORT_MIMES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type AllowedReportMime = (typeof ALLOWED_REPORT_MIMES)[number];

export const MAX_REPORT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

export const MIME_TO_EXT: Record<AllowedReportMime, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export interface MagicByteInspectionResult {
  readonly valid: boolean;
  readonly detectedMime: AllowedReportMime | null;
  readonly rejectionReason: string | null;
}

export function inspectReportMagicBytes(
  headerBytes: Uint8Array,
  declaredMime: AllowedReportMime,
): MagicByteInspectionResult {
  if (headerBytes.length < 8) {
    return {
      valid: false,
      detectedMime: null,
      rejectionReason: "Uploaded file is empty or truncated.",
    };
  }

  // Detect dangerous executable / markup / archive spoofs explicitly for telemetry
  const asciiPrefix = Buffer.from(headerBytes.subarray(0, Math.min(headerBytes.length, 64)))
    .toString("latin1")
    .trimStart()
    .toLowerCase();

  if (
    asciiPrefix.startsWith("<svg") ||
    asciiPrefix.startsWith("<?xml") ||
    asciiPrefix.startsWith("<!doctype") ||
    asciiPrefix.startsWith("<html") ||
    asciiPrefix.startsWith("<script")
  ) {
    return {
      valid: false,
      detectedMime: null,
      rejectionReason: "Disguised SVG/HTML/XML active content is strictly forbidden.",
    };
  }

  if (
    (headerBytes[0] === 0x4d && headerBytes[1] === 0x5a) || // MZ (PE/EXE)
    (headerBytes[0] === 0x7f &&
      headerBytes[1] === 0x45 &&
      headerBytes[2] === 0x4c &&
      headerBytes[3] === 0x46) || // ELF
    (headerBytes[0] === 0x50 &&
      headerBytes[1] === 0x4b &&
      headerBytes[2] === 0x03 &&
      headerBytes[3] === 0x04) // ZIP/DOCX/JAR
  ) {
    return {
      valid: false,
      detectedMime: null,
      rejectionReason: "Executable or archive file signatures are strictly forbidden.",
    };
  }

  let detected: AllowedReportMime | null = null;

  // PDF: %PDF-
  if (
    headerBytes[0] === 0x25 &&
    headerBytes[1] === 0x50 &&
    headerBytes[2] === 0x44 &&
    headerBytes[3] === 0x46 &&
    headerBytes[4] === 0x2d
  ) {
    detected = "application/pdf";
  }
  // JPEG: FF D8 FF
  else if (headerBytes[0] === 0xff && headerBytes[1] === 0xd8 && headerBytes[2] === 0xff) {
    detected = "image/jpeg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  else if (
    headerBytes[0] === 0x89 &&
    headerBytes[1] === 0x50 &&
    headerBytes[2] === 0x4e &&
    headerBytes[3] === 0x47 &&
    headerBytes[4] === 0x0d &&
    headerBytes[5] === 0x0a &&
    headerBytes[6] === 0x1a &&
    headerBytes[7] === 0x0a
  ) {
    detected = "image/png";
  }
  // WebP: RIFF....WEBP
  else if (
    headerBytes.length >= 12 &&
    headerBytes[0] === 0x52 &&
    headerBytes[1] === 0x49 &&
    headerBytes[2] === 0x46 &&
    headerBytes[3] === 0x46 &&
    headerBytes[8] === 0x57 &&
    headerBytes[9] === 0x45 &&
    headerBytes[10] === 0x42 &&
    headerBytes[11] === 0x50
  ) {
    detected = "image/webp";
  }

  if (!detected) {
    return {
      valid: false,
      detectedMime: null,
      rejectionReason: "File header does not match an allowed PDF, JPEG, PNG, or WebP signature.",
    };
  }

  if (detected !== declaredMime) {
    return {
      valid: false,
      detectedMime: detected,
      rejectionReason: `Declared content type (${declaredMime}) does not match actual file signature (${detected}).`,
    };
  }

  return { valid: true, detectedMime: detected, rejectionReason: null };
}

export function sanitizeReportFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "report";
  const cleaned = base.replace(/[^a-zA-Z0-9._\- ]+/g, "_").trim();
  return (cleaned || "report").slice(0, 160);
}
