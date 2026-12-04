/** Server-side checks for complaint images and voice notes. No disk paths. */

const IMAGE_MAX = 1_200_000;
const AUDIO_MAX = 1_200_000;
const IMAGE_B64_MAX = 1_700_000;
const AUDIO_B64_MAX = 1_700_000;

const IMAGE_URL = /^data:image\/(?:png|jpe?g|webp)(?:;[^,]*)?;base64,([a-z0-9+/=\s]+)$/i;
const AUDIO_URL = /^data:(?:audio|video)\/(?:webm|ogg|mp4|mpeg|mp3|wav|x-m4a|aac)(?:;[^,]*)?;base64,([a-z0-9+/=\s]+)$/i;

const SERVED = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "audio/webm",
  "audio/ogg",
  "audio/wav",
  "audio/mp4",
  "audio/mpeg",
]);

export type DecodedMedia = { mime: string; bytes: Uint8Array; size: number };
export type DecodeResult = { empty: true } | { error: string } | DecodedMedia;

export function isServedComplaintMime(mime: string) {
  return SERVED.has(mime);
}

export function clampVoiceDuration(value: unknown) {
  const n = Math.round(Number(value) || 0);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(120_000, n);
}

export function decodeComplaintImage(raw: unknown): DecodeResult {
  return decode(raw, "image");
}

export function decodeComplaintAudio(raw: unknown): DecodeResult {
  return decode(raw, "audio");
}

function decode(raw: unknown, kind: "image" | "audio"): DecodeResult {
  const text = String(raw ?? "").trim();
  if (!text) return { empty: true };
  const noun = kind === "image" ? "Image" : "Voice note";
  const typeError = kind === "image"
    ? "Use a JPG, PNG or WebP image."
    : "Use a WebM, MP4, Ogg or WAV voice note.";
  const sizeError = kind === "image" ? "Image must be under 1.2MB." : "Voice note must be under 1.2MB.";
  if (text === "too-large") return { error: sizeError };
  const match = (kind === "image" ? IMAGE_URL : AUDIO_URL).exec(text);
  if (!match) return { error: typeError };
  const b64 = match[1].replace(/\s/g, "");
  if (!b64) return { error: typeError };
  if (b64.length > (kind === "image" ? IMAGE_B64_MAX : AUDIO_B64_MAX)) return { error: sizeError };
  const bytes = Buffer.from(b64, "base64");
  const max = kind === "image" ? IMAGE_MAX : AUDIO_MAX;
  if (!bytes.length || bytes.length > max) return { error: sizeError };
  const mime = kind === "image" ? imageMime(bytes) : audioMime(bytes);
  if (!mime) return { error: typeError };
  return { mime, bytes, size: bytes.length };
}

function imageMime(bytes: Uint8Array) {
  if (bytes.length < 12) return "";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  return "";
}

function audioMime(bytes: Uint8Array) {
  if (bytes.length < 12) return "";
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "audio/webm";
  if (ascii(bytes, 0, 4) === "OggS") return "audio/ogg";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WAVE") return "audio/wav";
  if (ascii(bytes, 0, 3) === "ID3") return "audio/mpeg";
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "audio/mpeg";
  if (ascii(bytes, 4, 8) === "ftyp") {
    const brand = ascii(bytes, 8, 12).toLowerCase();
    if (brand === "avif" || brand === "avis" || brand === "heic" || brand === "mif1") return "";
    return "audio/mp4";
  }
  return "";
}

function ascii(bytes: Uint8Array, start: number, end: number) {
  return String.fromCharCode(...bytes.slice(start, end));
}
