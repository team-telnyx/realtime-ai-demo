/**
 * Helpers to move between base64 wire frames and Int16Array sample buffers.
 *
 * Both Telnyx (L16) and OpenAI (pcm16) ship samples in little-endian on the
 * WebSocket — we confirmed that empirically by capturing raw frames at every
 * stage and listening to the LE/BE renderings (see CAPTURE_AUDIO and
 * dump-to-wavs). Even though RFC 3551 specifies network byte order for L16
 * RTP payloads, Telnyx normalizes byte order before WS delivery, so we never
 * need to swap.
 *
 * Int16Array stores values in host byte order (LE on every platform we run
 * on), so the conversion is just owning the bytes and viewing them.
 */

export function b64LEtoInt16(b64: string): Int16Array {
  const bytes = Buffer.from(b64, "base64");
  const aligned = bytes.length % 2 === 0 ? bytes : bytes.subarray(0, bytes.length - 1);
  // Copy into a fresh Buffer so we own the underlying memory cleanly.
  const owned = Buffer.from(aligned);
  return new Int16Array(owned.buffer, owned.byteOffset, owned.length / 2);
}

export function int16toB64LE(samples: Int16Array): string {
  const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  return bytes.toString("base64");
}
