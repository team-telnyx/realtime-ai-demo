import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import type { AppConfig } from "./config.js";
import { log, warn } from "./log.js";
import { dial } from "./telnyx/api.js";
import { parseTelnyxWebhook } from "./telnyx/webhook.js";
import { CallSession } from "./bridge/session.js";
import { CODECS, parseCodec, type CodecProfile } from "./codecs.js";

export const STREAM_PATH = "/media-stream";
export const WEBHOOK_PATH = "/webhook";
export const TRIGGER_PATH = "/start-call";

interface PendingCall {
  token: string;
  expiresAt: number;
  codec: CodecProfile;
}

export class AppServer {
  private http: Server;
  private wss: WebSocketServer;
  /** placeholder callId -> per-call upgrade token + chosen codec. */
  private pendingTokens = new Map<string, PendingCall>();
  private active = new Set<CallSession>();
  /** Public URL the outside world can reach us at. Set after ngrok is up. */
  private publicUrl: string | null = null;

  constructor(private readonly cfg: AppConfig) {
    this.http = createServer((req, res) => this.handleHttp(req, res));
    this.wss = new WebSocketServer({ noServer: true });
    this.http.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname !== STREAM_PATH) {
        socket.destroy();
        return;
      }
      const callId = url.searchParams.get("callId") ?? "";
      const token = url.searchParams.get("token") ?? "";
      const pending = this.consumeToken(callId, token);
      if (!pending) {
        warn("server", `rejecting WS upgrade for callId=${callId} (bad token)`);
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) =>
        this.onTelnyxConnection(ws, callId, pending.codec),
      );
    });
  }

  setPublicUrl(url: string): void {
    this.publicUrl = url;
  }

  listen(): Promise<void> {
    return new Promise((resolve) => {
      this.http.listen(this.cfg.port, () => {
        log("server", `http+ws listening on :${this.cfg.port}`);
        resolve();
      });
    });
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("telnyx-realtime-ai-demo up\n");
      return;
    }
    if (req.method === "POST" && url.pathname === WEBHOOK_PATH) {
      await this.handleTelnyxWebhook(req, res);
      return;
    }
    if (req.method === "POST" && url.pathname === TRIGGER_PATH) {
      await this.handleTriggerCall(req, res);
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found\n");
  }

  private async handleTelnyxWebhook(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
    const evt = parseTelnyxWebhook(body);
    if (!evt) {
      warn("webhook", "could not parse Telnyx webhook body");
      return;
    }
    log(
      "webhook",
      `${evt.event_type} call=${evt.payload.call_control_id ?? "?"}` +
        (evt.payload.hangup_cause ? ` cause=${evt.payload.hangup_cause}` : ""),
    );
  }

  private async handleTriggerCall(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.publicUrl) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "ngrok tunnel not ready yet" }));
      return;
    }
    const body = await readBody(req);
    let parsed: { to?: string; codec?: string };
    try {
      parsed = JSON.parse(body) as { to?: string; codec?: string };
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "body must be JSON {\"to\":\"+1...\", \"codec\":\"pcmu|l16\"}" }));
      return;
    }
    if (!parsed.to || !/^\+\d{6,15}$/.test(parsed.to)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "to must be E.164 (e.g. +13125550123)" }));
      return;
    }
    let codec: CodecProfile;
    try {
      codec = CODECS[parseCodec(parsed.codec ?? "pcmu")];
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
      return;
    }

    const token = randomUUID();
    const callIdPlaceholder = randomUUID();
    const streamUrl =
      `${this.publicUrl.replace(/^http/, "ws")}${STREAM_PATH}` +
      `?callId=${encodeURIComponent(callIdPlaceholder)}&token=${encodeURIComponent(token)}`;

    // Stage the token BEFORE dialing — Telnyx opens the media WS in parallel
    // with returning the dial response, and the WS upgrade can arrive first.
    this.pendingTokens.set(callIdPlaceholder, {
      token,
      expiresAt: Date.now() + 5 * 60_000,
      codec,
    });

    try {
      const result = await dial({
        apiKey: this.cfg.telnyx.apiKey,
        connectionId: this.cfg.telnyx.connectionId,
        to: parsed.to,
        from: this.cfg.telnyx.fromNumber,
        streamUrl,
        streamAuthToken: token,
        codec,
        clientState: Buffer.from(callIdPlaceholder).toString("base64"),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, codec: codec.id, ...result }));
    } catch (e) {
      this.pendingTokens.delete(callIdPlaceholder);
      const message = e instanceof Error ? e.message : String(e);
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: message }));
    }
  }

  private consumeToken(callId: string, token: string): PendingCall | null {
    const entry = this.pendingTokens.get(callId);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      this.pendingTokens.delete(callId);
      return null;
    }
    if (entry.token !== token) return null;
    this.pendingTokens.delete(callId);
    return entry;
  }

  private onTelnyxConnection(ws: WebSocket, callId: string, codec: CodecProfile): void {
    log("server", `telnyx ws upgrade callId=${callId} codec=${codec.id}`);
    let session: CallSession;
    session = new CallSession(this.cfg, codec, ws, () => this.active.delete(session));
    this.active.add(session);
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
