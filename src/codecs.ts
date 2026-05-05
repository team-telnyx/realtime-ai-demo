/**
 * Codec profiles. Picks one set of consistent values for both the Telnyx
 * media-stream config and the OpenAI Realtime session.update.
 *
 * "pcmu"  PCMU 8 kHz both legs, pure base64 passthrough — no transcoding.
 * "l16"   L16 16 kHz on Telnyx, audio/pcm@24000 on OpenAI. OpenAI hard-
 *         rejects pcm16 below 24 kHz (verified by API error), so we
 *         resample 16↔24 kHz in both directions. Both sides are LE int16
 *         on the WebSocket (Telnyx normalizes the RTP byte order before
 *         delivering, verified by capturing raw frames and listening),
 *         so no byte-swap is required.
 */
export type Codec = "pcmu" | "l16";

export type OpenAIAudioFormat =
  | { type: "audio/pcmu" }
  | { type: "audio/pcm"; rate: number };

export interface CodecProfile {
  id: Codec;
  telnyx: {
    streamCodec: "PCMU" | "L16";
    streamBidirectionalCodec: "PCMU" | "L16";
    streamBidirectionalSamplingRate: 8000 | 16000;
  };
  openaiFormat: OpenAIAudioFormat;
  /** True when frames must be resampled and byte-swapped between Telnyx
   *  (L16 16 kHz, big-endian) and OpenAI (pcm16 24 kHz, little-endian). */
  wideband: boolean;
  /** Bytes per millisecond on the Telnyx wire — for caller audio-clock. */
  bytesPerMs: number;
  /** Bytes per ms on the OpenAI wire — for sizing assistant-item audio.
   *  PCMU 8k = 8; pcm16 24k = 48 (24 samples × 2 bytes/sample). */
  openaiBytesPerMs: number;
  /** What we expect Telnyx's `start.media_format` to look like. Mismatch
   *  here means the carrier or Telnyx silently transcoded us down. */
  expectedTelnyxStart: { encoding: string; sampleRate: number };
}

export const CODECS: Record<Codec, CodecProfile> = {
  pcmu: {
    id: "pcmu",
    telnyx: {
      streamCodec: "PCMU",
      streamBidirectionalCodec: "PCMU",
      streamBidirectionalSamplingRate: 8000,
    },
    openaiFormat: { type: "audio/pcmu" },
    wideband: false,
    bytesPerMs: 8, // 8 kHz × 1 byte/sample
    openaiBytesPerMs: 8, // same: PCMU 8 kHz both ways
    expectedTelnyxStart: { encoding: "PCMU", sampleRate: 8000 },
  },
  l16: {
    id: "l16",
    telnyx: {
      streamCodec: "L16",
      streamBidirectionalCodec: "L16",
      streamBidirectionalSamplingRate: 16000,
    },
    openaiFormat: { type: "audio/pcm", rate: 24000 },
    wideband: true,
    bytesPerMs: 32, // 16 kHz × 2 bytes/sample (Telnyx side)
    openaiBytesPerMs: 48, // 24 kHz × 2 bytes/sample (OpenAI side)
    expectedTelnyxStart: { encoding: "L16", sampleRate: 16000 },
  },
};

export function parseCodec(input: string): Codec {
  const v = input.trim().toLowerCase();
  if (v === "pcmu" || v === "l16") return v;
  throw new Error(`Unknown codec "${input}". Valid values: pcmu, l16`);
}
