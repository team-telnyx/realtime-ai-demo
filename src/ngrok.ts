import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as ngrok from "@ngrok/ngrok";
import { log } from "./log.js";

export interface NgrokOptions {
  authtoken: string;
  port: number;
  domain: string | null;
}

export interface Tunnel {
  url: string;
  close: () => Promise<void>;
}

export async function startNgrok(opts: NgrokOptions): Promise<Tunnel> {
  const listenerOptions: Parameters<typeof ngrok.forward>[0] = {
    addr: opts.port,
    authtoken: opts.authtoken,
  };
  if (opts.domain) {
    (listenerOptions as { domain?: string }).domain = opts.domain;
  }
  const listener = await ngrok.forward(listenerOptions);
  const url = listener.url();
  if (!url) throw new Error("ngrok returned no URL");
  log("ngrok", `tunnel up: ${url}`);
  return {
    url,
    close: async () => {
      await listener.close();
    },
  };
}

/**
 * Read the authtoken from the local ngrok CLI config so users who already
 * ran `ngrok config add-authtoken …` don't have to paste it again into .env.
 *
 * Supports both layouts the agent has shipped:
 *   v2:  `authtoken: <token>`            (top level)
 *   v3:  `agent:\n  authtoken: <token>`  (nested under agent)
 *
 * Returns null if no config file is present or no token is found.
 */
export function findLocalNgrokAuthtoken(): string | null {
  const candidates = [
    join(homedir(), "Library", "Application Support", "ngrok", "ngrok.yml"),
    join(homedir(), ".config", "ngrok", "ngrok.yml"),
    join(homedir(), ".ngrok2", "ngrok.yml"),
  ];
  for (const path of candidates) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    // Match `authtoken:` regardless of indentation. The first occurrence wins;
    // both v2 and v3 only have one.
    const m = text.match(/^[ \t]*authtoken:[ \t]*['"]?([A-Za-z0-9_\-]+)['"]?/m);
    if (m && m[1]) {
      log("ngrok", `using authtoken from ${path}`);
      return m[1];
    }
  }
  return null;
}
