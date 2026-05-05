/**
 * Helpers to move between base64 wire frames and Int16Array sample buffers.
 *
 * Telnyx ships L16 in big-endian (RTP convention).
 * OpenAI ships pcm16 in little-endian (host order on x86/ARM).
 * We always work in Int16Array internally (which uses host byte order, LE on
 * the platforms this app targets), so the BE↔LE conversion is a single
 * `Buffer.swap16()` at the boundary.
 */

/** Decode a base64 BE-int16 frame to an Int16Array (host LE). */
export function b64BEtoInt16(b64: string): Int16Array {
  const bytes = Buffer.from(b64, "base64");
  const aligned = bytes.length % 2 === 0 ? bytes : bytes.subarray(0, bytes.length - 1);
  // Copy so we own the bytes; swap16 mutates in place.
  const owned = Buffer.from(aligned);
  owned.swap16();
  return new Int16Array(owned.buffer, owned.byteOffset, owned.length / 2);
}

/** Encode an Int16Array (host LE) as a base64 BE-int16 frame. */
export function int16toB64BE(samples: Int16Array): string {
  const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const owned = Buffer.from(bytes);
  owned.swap16();
  return owned.toString("base64");
}

/** Decode a base64 LE-int16 frame to an Int16Array (host LE). */
export function b64LEtoInt16(b64: string): Int16Array {
  const bytes = Buffer.from(b64, "base64");
  const aligned = bytes.length % 2 === 0 ? bytes : bytes.subarray(0, bytes.length - 1);
  const owned = Buffer.from(aligned);
  return new Int16Array(owned.buffer, owned.byteOffset, owned.length / 2);
}

/** Encode an Int16Array (host LE) as a base64 LE-int16 frame. */
export function int16toB64LE(samples: Int16Array): string {
  const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  return bytes.toString("base64");
}
