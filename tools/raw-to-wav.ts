/**
 * Wrap raw int16-PCM bytes from a dumps/.../foo.raw file in a WAV header
 * so they can be played in any audio app.
 *
 * Usage:
 *   pnpm tsx tools/raw-to-wav.ts <input.raw> <samplerate> <output.wav> [--swap]
 *
 * --swap byte-swaps every 16-bit pair before writing. Use it on files you
 * know are big-endian (e.g. anything captured from a Telnyx L16 stream)
 * because the WAV format always interprets PCM as little-endian.
 */

import { readFile, writeFile } from "node:fs/promises";

function buildWavHeader(numBytes: number, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + numBytes, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM fmt-chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(numBytes, 40);
  return header;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const swap = args.includes("--swap");
  const positional = args.filter((a) => !a.startsWith("--"));
  const [input, rateStr, output] = positional;
  if (!input || !rateStr || !output) {
    console.error(
      "usage: pnpm tsx tools/raw-to-wav.ts <input.raw> <samplerate> <output.wav> [--swap]",
    );
    process.exit(1);
  }
  const sampleRate = Number.parseInt(rateStr, 10);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    console.error(`bad sample rate: ${rateStr}`);
    process.exit(1);
  }

  let bytes = await readFile(input);
  // Trim trailing odd byte if present (shouldn't happen, defensive).
  if (bytes.length % 2 !== 0) bytes = bytes.subarray(0, bytes.length - 1);

  if (swap) {
    const swapped = Buffer.from(bytes);
    swapped.swap16();
    bytes = swapped;
  }

  const header = buildWavHeader(bytes.length, sampleRate);
  await writeFile(output, Buffer.concat([header, bytes]));
  const numSamples = bytes.length / 2;
  const durationMs = (numSamples / sampleRate) * 1000;
  console.log(
    `wrote ${output}: ${numSamples} samples @ ${sampleRate} Hz (${durationMs.toFixed(0)} ms)${
      swap ? " (byte-swapped)" : ""
    }`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
