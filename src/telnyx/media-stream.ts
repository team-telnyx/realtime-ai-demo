import type { WebSocket } from "ws";
import { log, warn } from "../log.js";

/**
 * Normalized event union surfaced to the rest of the app.
 * Whatever Telnyx-specific field shape lands on the wire, downstream
 * (the bridge) only sees these.
 */
export type MediaStreamEvent =
  | {
      kind: "start";
      streamId: string;
      callControlId: string;
      callSessionId: string;
      from: string;
      to: string;
      clientState: string | undefined;
      mediaFormat: { encoding: string; sampleRate: number; channels: number };
    }
  | { kind: "media"; streamId: string; track: string; payloadBase64: string }
  | { kind: "mark"; streamId: string; name: string }
  | { kind: "dtmf"; streamId: string; digit: string }
  | { kind: "stop"; streamId: string }
  | { kind: "error"; code: number; title: string; detail: string };

interface RawTelnyxFrame {
  event: string;
  stream_id?: string;
  start?: {
    call_control_id: string;
    call_session_id: string;
    from: string;
    to: string;
    client_state?: string;
    media_format: { encoding: string; sample_rate: number; channels: number };
  };
  media?: { track: string; chunk: string; timestamp: string; payload: string };
  mark?: { name: string };
  dtmf?: { digit: string };
  stop?: { call_control_id: string };
  payload?: { code: number; title: string; detail: string };
}

export function parseTelnyxFrame(raw: string): MediaStreamEvent | null {
  let frame: RawTelnyxFrame;
  try {
    frame = JSON.parse(raw) as RawTelnyxFrame;
  } catch {
    return null;
  }

  switch (frame.event) {
    case "connected":
      return null;
    case "start":
      if (!frame.start || !frame.stream_id) return null;
      return {
        kind: "start",
        streamId: frame.stream_id,
        callControlId: frame.start.call_control_id,
        callSessionId: frame.start.call_session_id,
        from: frame.start.from,
        to: frame.start.to,
        clientState: frame.start.client_state,
        mediaFormat: {
          encoding: frame.start.media_format.encoding,
          sampleRate: frame.start.media_format.sample_rate,
          channels: frame.start.media_format.channels,
        },
      };
    case "media":
      if (!frame.media || !frame.stream_id) return null;
      return {
        kind: "media",
        streamId: frame.stream_id,
        track: frame.media.track,
        payloadBase64: frame.media.payload,
      };
    case "mark":
      if (!frame.mark || !frame.stream_id) return null;
      return { kind: "mark", streamId: frame.stream_id, name: frame.mark.name };
    case "dtmf":
      if (!frame.dtmf || !frame.stream_id) return null;
      return {
        kind: "dtmf",
        streamId: frame.stream_id,
        digit: frame.dtmf.digit,
      };
    case "stop":
      if (!frame.stream_id) return null;
      return { kind: "stop", streamId: frame.stream_id };
    case "error":
      if (!frame.payload) return null;
      return {
        kind: "error",
        code: frame.payload.code,
        title: frame.payload.title,
        detail: frame.payload.detail,
      };
    default:
      return null;
  }
}

/** Build outbound frames Telnyx accepts on the same WebSocket. */
export function buildMediaFrame(payloadBase64: string): string {
  return JSON.stringify({ event: "media", media: { payload: payloadBase64 } });
}

export function buildMarkFrame(name: string): string {
  return JSON.stringify({ event: "mark", mark: { name } });
}

export function buildClearFrame(): string {
  return JSON.stringify({ event: "clear" });
}

/**
 * Sender bound to a single Telnyx WS. Provided to the bridge so it can push
 * audio/marks/clears without knowing what's underneath.
 */
export class TelnyxStreamSender {
  constructor(private readonly ws: WebSocket) {}

  sendMedia(payloadBase64: string): void {
    if (this.ws.readyState !== this.ws.OPEN) return;
    this.ws.send(buildMediaFrame(payloadBase64));
  }

  sendMark(name: string): void {
    if (this.ws.readyState !== this.ws.OPEN) return;
    this.ws.send(buildMarkFrame(name));
  }

  sendClear(): void {
    if (this.ws.readyState !== this.ws.OPEN) return;
    this.ws.send(buildClearFrame());
  }

  close(reason?: string): void {
    try {
      this.ws.close(1000, reason);
    } catch (e) {
      warn("telnyx-ws", "close threw", e);
    }
  }
}

/** Loops through incoming WS frames, calling onEvent for each parsed one. */
export function attachTelnyxStream(
  ws: WebSocket,
  onEvent: (e: MediaStreamEvent) => void,
  onClose: () => void,
): TelnyxStreamSender {
  ws.on("message", (data) => {
    const raw = typeof data === "string" ? data : data.toString("utf8");
    const ev = parseTelnyxFrame(raw);
    if (ev) onEvent(ev);
  });
  ws.on("close", (code, reason) => {
    log("telnyx-ws", `closed code=${code} reason=${reason.toString()}`);
    onClose();
  });
  ws.on("error", (e) => {
    warn("telnyx-ws", "error", e);
  });
  return new TelnyxStreamSender(ws);
}
