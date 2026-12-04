import assert from "node:assert/strict";
import test from "node:test";
import { decodeComplaintAudio, decodeComplaintImage } from "@/lib/complaint-media";

// Magic-byte checks only. No microphone and no database.

function dataUrl(mime: string, bytes: Buffer) {
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

function errorOf(result: { error?: string }) {
  return "error" in result ? String(result.error) : "";
}

test("complaint media accepts real images and voice notes and rejects executables", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const webp = Buffer.alloc(16);
  webp.write("RIFF", 0);
  webp.write("WEBP", 8);
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const mp4 = Buffer.alloc(16);
  mp4.write("ftyp", 4);
  mp4.write("mp42", 8);
  const avif = Buffer.alloc(16);
  avif.write("ftyp", 4);
  avif.write("avif", 8);
  const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const exe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(14)]);
  const html = Buffer.from("<html><script>alert(1)</script> pad");

  assert.equal("empty" in decodeComplaintImage(""), true);
  assert.equal("mime" in decodeComplaintImage(dataUrl("image/png", png)) && (decodeComplaintImage(dataUrl("image/png", png)) as { mime: string }).mime, "image/png");
  assert.equal((decodeComplaintImage(dataUrl("image/jpeg", jpeg)) as { mime?: string }).mime, "image/jpeg");
  assert.equal((decodeComplaintImage(dataUrl("image/webp", webp)) as { mime?: string }).mime, "image/webp");
  assert.match(errorOf(decodeComplaintImage(dataUrl("image/png", html))), /JPG, PNG or WebP/);
  assert.match(errorOf(decodeComplaintImage(dataUrl("image/png", elf))), /JPG, PNG or WebP/);
  assert.match(errorOf(decodeComplaintImage(dataUrl("image/png", exe))), /JPG, PNG or WebP/);
  assert.match(errorOf(decodeComplaintImage("too-large")), /1\.2MB/);

  assert.equal((decodeComplaintAudio(dataUrl("audio/webm;codecs=opus", webm)) as { mime?: string }).mime, "audio/webm");
  assert.equal((decodeComplaintAudio(dataUrl("audio/mp4", mp4)) as { mime?: string }).mime, "audio/mp4");
  assert.match(errorOf(decodeComplaintAudio(dataUrl("audio/mp4", avif))), /voice note/);
  assert.match(errorOf(decodeComplaintAudio(dataUrl("audio/webm", elf))), /voice note/);
  assert.match(errorOf(decodeComplaintAudio(dataUrl("image/png", png))), /voice note/);
});
