/**
 * Convert all the raw audio dumps from one captured call into WAV files
 * you can play in any audio app. Generates the full diagnostic set:
 *
 *   1-ai-direct.wav            What OpenAI sent us (24 k LE)
 *   2-caller-to-openai.wav     What we forwarded to OpenAI (24 k LE)
 *   3-caller-raw.wav           What Telnyx sent us, byte-swapped (16 k)
 *   4-ai-to-telnyx.wav         What we sent to Telnyx, byte-swapped (16 k)
 *   4b-ai-to-telnyx-LE.wav     CONTROL: same as 4 but no byte-swap, so
 *                              you can hear which endianness Telnyx wants.
 *
 * Usage:
 *   pnpm dump-to-wavs                       # auto-pick the newest dumps/ dir
 *   pnpm dump-to-wavs <path-to-dump-dir>    # specific dump
 */

import { readdir, readFile, stat, writeFile, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";

interface Conversion {
  input: string;
  output: string;
  sampleRate: number;
  swap: boolean;
}

// Each raw byte stream is rendered both with and without a byte-swap, so by
// listening you can directly verify which endianness the underlying wire
// actually uses. The "clean-sounding" version reveals the real byte order.
const CONVERSIONS: Conversion[] = [
  { input: "ai-from-openai.raw", output: "1a-ai-direct-LE.wav", sampleRate: 24000, swap: false },
  { input: "ai-from-openai.raw", output: "1b-ai-direct-BE.wav", sampleRate: 24000, swap: true },
  { input: "caller-to-openai.raw", output: "2a-caller-to-openai-LE.wav", sampleRate: 24000, swap: false },
  { input: "caller-to-openai.raw", output: "2b-caller-to-openai-BE.wav", sampleRate: 24000, swap: true },
  { input: "caller-from-telnyx.raw", output: "3a-caller-raw-LE.wav", sampleRate: 16000, swap: false },
  { input: "caller-from-telnyx.raw", output: "3b-caller-raw-BE.wav", sampleRate: 16000, swap: true },
  { input: "ai-to-telnyx.raw", output: "4a-ai-to-telnyx-LE.wav", sampleRate: 16000, swap: false },
  { input: "ai-to-telnyx.raw", output: "4b-ai-to-telnyx-BE.wav", sampleRate: 16000, swap: true },
];

function buildWavHeader(numBytes: number, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + numBytes, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(numBytes, 40);
  return header;
}

async function convertOne(
  dumpDir: string,
  outDir: string,
  c: Conversion,
): Promise<string> {
  const inputPath = resolve(dumpDir, c.input);
  let bytes: Buffer;
  try {
    bytes = await readFile(inputPath);
  } catch {
    return `${c.output}: SKIP (no ${c.input})`;
  }
  if (bytes.length === 0) return `${c.output}: SKIP (empty)`;
  if (bytes.length % 2 !== 0) bytes = bytes.subarray(0, bytes.length - 1);
  if (c.swap) {
    const owned = Buffer.from(bytes);
    owned.swap16();
    bytes = owned;
  }
  const header = buildWavHeader(bytes.length, c.sampleRate);
  const outPath = resolve(outDir, c.output);
  await writeFile(outPath, Buffer.concat([header, bytes]));
  const samples = bytes.length / 2;
  const ms = (samples / c.sampleRate) * 1000;
  return `${c.output}: ${samples} samples @ ${c.sampleRate} Hz (${ms.toFixed(0)} ms)${
    c.swap ? " [swapped]" : ""
  }`;
}

async function pickLatestDumpDir(): Promise<string> {
  const root = resolve(process.cwd(), "dumps");
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    throw new Error(
      `no dumps/ directory found at ${root}. Run a call with CAPTURE_AUDIO=1 first.`,
    );
  }
  const withMtime = await Promise.all(
    entries.map(async (name) => {
      const full = join(root, name);
      const s = await stat(full);
      return { full, mtime: s.mtimeMs, isDir: s.isDirectory() };
    }),
  );
  const dirs = withMtime
    .filter((e) => e.isDir)
    .sort((a, b) => b.mtime - a.mtime);
  if (dirs.length === 0) {
    throw new Error(`no subdirectories under ${root}/. Run a call first.`);
  }
  return dirs[0]!.full;
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  const dumpDir = arg ? resolve(arg) : await pickLatestDumpDir();
  console.log(`source: ${dumpDir}`);
  const outDir = resolve(dumpDir, "wavs");
  await mkdir(outDir, { recursive: true });

  for (const c of CONVERSIONS) {
    const result = await convertOne(dumpDir, outDir, c);
    console.log(`  ${result}`);
  }
  console.log(`\nWAVs written to: ${outDir}`);
  console.log(`Open in your audio app:`);
  console.log(`  open "${outDir}"`);
  console.log(`\nDecision guide (the "clean" file in each pair tells you the byte order on that wire):`);
  console.log(`  1a vs 1b — what OpenAI returned`);
  console.log(`  2a vs 2b — what we forwarded to OpenAI`);
  console.log(`  3a vs 3b — what Telnyx delivered to us (raw)`);
  console.log(`  4a vs 4b — what we shipped to Telnyx`);
  console.log(`Each pair: if the *-LE.wav sounds clean, that wire is little-endian; if *-BE.wav is clean, big-endian.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
