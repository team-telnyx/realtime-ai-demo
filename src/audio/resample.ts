// libsamplerate-js is published as CommonJS. Node ESM can't grab named
// exports off CJS modules cleanly, so import the whole module namespace
// and destructure.
import LibSampleRate from "@alexanderolsen/libsamplerate-js";
const { create, ConverterType } = LibSampleRate;

type SRC = Awaited<ReturnType<typeof create>>;

/**
 * Streaming Int16 resampler backed by libsamplerate-js (WASM port of Secret
 * Rabbit Code). Pinned to mono. Uses the libsamplerate "full" API which is
 * designed for processing many small live chunks while preserving filter
 * state across calls — exactly our use case.
 *
 * Quality is `SRC_SINC_FASTEST` — confusingly named, it still does proper
 * sinc-based resampling with ~97 dB stop-band attenuation, far above what
 * voice calls need. Stepping up to SRC_SINC_MEDIUM_QUALITY costs CPU for
 * inaudible-on-phone gains.
 *
 * libsamplerate works in Float32 normalized to [-1, 1]; the Int16 conversion
 * lives here so callers stay in their natural integer wire format.
 */
export class Int16Resampler {
  private constructor(private readonly src: SRC) {}

  static async create(
    inputRate: number,
    outputRate: number,
  ): Promise<Int16Resampler> {
    const src = await create(1, inputRate, outputRate, {
      converterType: ConverterType.SRC_SINC_FASTEST,
    });
    return new Int16Resampler(src);
  }

  process(input: Int16Array): Int16Array {
    if (input.length === 0) return new Int16Array(0);

    // Int16 → normalized Float32.
    const inFloat = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      inFloat[i] = input[i]! / 32768;
    }

    // Resample. libsamplerate carries its filter delay-line internally.
    const outFloat = this.src.full(inFloat);

    // Float32 → Int16 with clamping.
    const outInt = new Int16Array(outFloat.length);
    for (let i = 0; i < outFloat.length; i++) {
      const v = Math.round(outFloat[i]! * 32768);
      outInt[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
    }
    return outInt;
  }

  destroy(): void {
    this.src.destroy();
  }
}
