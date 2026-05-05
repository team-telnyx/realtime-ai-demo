import "dotenv/config";
import { findLocalNgrokAuthtoken } from "./ngrok.js";

function required(key: string): string {
  const v = process.env[key];
  if (!v || v.trim() === "") {
    throw new Error(`Missing required env var: ${key}. Copy .env.example to .env and fill it in.`);
  }
  return v;
}

function optional(key: string, fallback: string): string {
  const v = process.env[key];
  return v && v.trim() !== "" ? v : fallback;
}

function resolveNgrokAuthtoken(): string {
  const fromEnv = process.env.NGROK_AUTHTOKEN?.trim();
  if (fromEnv) return fromEnv;
  const fromCli = findLocalNgrokAuthtoken();
  if (fromCli) return fromCli;
  throw new Error(
    "No ngrok authtoken found. Either set NGROK_AUTHTOKEN in .env or run " +
      "`ngrok config add-authtoken <your-token>` so the CLI config picks it up.",
  );
}

export interface AppConfig {
  telnyx: {
    apiKey: string;
    connectionId: string;
    fromNumber: string;
  };
  openai: {
    apiKey: string;
    model: string;
    voice: string;
  };
  ngrok: {
    authtoken: string;
    domain: string | null;
  };
  port: number;
  todosFile: string;
}

export function loadConfig(): AppConfig {
  return {
    telnyx: {
      apiKey: required("TELNYX_API_KEY"),
      connectionId: required("TELNYX_CONNECTION_ID"),
      fromNumber: required("TELNYX_FROM_NUMBER"),
    },
    openai: {
      apiKey: required("OPENAI_API_KEY"),
      model: optional("OPENAI_REALTIME_MODEL", "gpt-realtime-1.5"),
      voice: optional("OPENAI_REALTIME_VOICE", "marin"),
    },
    ngrok: {
      authtoken: resolveNgrokAuthtoken(),
      domain: process.env.NGROK_DOMAIN?.trim() || null,
    },
    port: Number.parseInt(optional("PORT", "8080"), 10),
    todosFile: optional("TODOS_FILE", "todos.md"),
  };
}
