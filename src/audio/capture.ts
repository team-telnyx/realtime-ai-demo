import { createWriteStream, type WriteStream } from "node:fs";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { log } from "../log.js";

/**
 * Append-only dump of raw audio bytes to per-call files. Used for offline
 * debugging: we capture exactly what we received from each WS and exactly
 * what we forwarded, so the resample/byte-swap pipeline can be checked by
 * ear with the raw-to-wav tool.
 *
 * Opt in by setting CAPTURE_AUDIO=1 in the environment.
 */
export class FrameDumper {
  private streams = new Map<string, WriteStream>();
  private closed = false;

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  write(filename: string, bytes: Buffer): void {
    if (this.closed) return;
    let s = this.streams.get(filename);
    if (!s) {
      s = createWriteStream(resolve(this.dir, filename));
      this.streams.set(filename, s);
    }
    s.write(bytes);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const s of this.streams.values()) s.end();
    log("capture", `wrote dumps to ${this.dir}`);
  }
}

export function maybeCreateDumper(callTag: string): FrameDumper | null {
  if (process.env.CAPTURE_AUDIO !== "1") return null;
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = resolve(process.cwd(), "dumps", `${ts}-${callTag}`);
  log("capture", `audio capture enabled, writing to ${dir}`);
  return new FrameDumper(dir);
}
