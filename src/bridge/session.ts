import type { WebSocket } from "ws";
import { log, warn } from "../log.js";
import {
  attachTelnyxStream,
  type MediaStreamEvent,
  type TelnyxStreamSender,
} from "../telnyx/media-stream.js";
import { OpenAIRealtimeClient } from "../openai/realtime.js";
import { dispatchTool } from "../tools/todos.js";
import type { AppConfig } from "../config.js";

/**
 * One CallSession per phone call. Wires the Telnyx media WS together with a
 * fresh OpenAI Realtime WS, owns the per-call state needed for barge-in
 * (track the latest assistant item id and the audio-clock to send a
 * truncate event), and tears both sides down on hangup.
 */
export class CallSession {
  private telnyx: TelnyxStreamSender | null = null;
  private openai: OpenAIRealtimeClient;
  private streamId: string | null = null;
  private callControlId: string | null = null;
  /** Most recent assistant item the model is producing audio for. */
  private latestAssistantItemId: string | null = null;
  /**
   * Audio clock in milliseconds of caller audio we've received. Used as the
   * reference timestamp when computing how much of an assistant turn the
   * caller actually heard before they interrupted.
   */
  private callerAudioMs = 0;
  private assistantTurnStartMs: number | null = null;
  /** PCMU 8 kHz: 1 byte per sample, 8 samples per ms. base64 expands ×4/3. */
  private static readonly PCMU_BASE64_BYTES_PER_MS = 8 * (4 / 3);
  private closed = false;

  constructor(
    private readonly cfg: AppConfig,
    telnyxWs: WebSocket,
    private readonly onEnd: () => void,
  ) {
    this.openai = new OpenAIRealtimeClient({
      apiKey: cfg.openai.apiKey,
      model: cfg.openai.model,
      voice: cfg.openai.voice,
      onAudioDelta: (b64, itemId) => this.onAssistantAudio(b64, itemId),
      onSpeechStarted: () => this.onCallerSpeechStarted(),
      onFunctionCall: (c) => this.onFunctionCall(c),
      // Triggers a greeting once both sides are ready, regardless of order.
      onSessionReady: () => {
        if (this.streamId !== null) this.openai.greetIfNeeded();
      },
      onClose: () => this.shutdown("openai-closed"),
    });

    this.telnyx = attachTelnyxStream(
      telnyxWs,
      (e) => this.onTelnyxEvent(e),
      () => this.shutdown("telnyx-closed"),
    );
  }

  private onTelnyxEvent(e: MediaStreamEvent): void {
    switch (e.kind) {
      case "start":
        this.streamId = e.streamId;
        this.callControlId = e.callControlId;
        log(
          "bridge",
          `stream open call=${e.callControlId} from=${e.from} to=${e.to} fmt=${e.mediaFormat.encoding}/${e.mediaFormat.sampleRate}`,
        );
        // Telnyx is now ready to play audio; trigger the greeting. If OpenAI
        // isn't ready yet, the call is a no-op and the OpenAI session.updated
        // handler will pick it up later.
        this.openai.greetIfNeeded();
        break;

      case "media":
        // Track caller audio clock for barge-in math. Inbound track only;
        // outbound (our own AI audio echoed back) shouldn't reset the clock.
        if (e.track === "inbound" || e.track === "inbound_track") {
          this.callerAudioMs += this.estimateMsFromBase64(e.payloadBase64);
        }
        if (this.openai.isReady()) {
          this.openai.appendInputAudio(e.payloadBase64);
        }
        break;

      case "mark":
        // Telnyx ack of a queued mark we sent. Could be used to count
        // outstanding playback chunks; not needed for the PoC.
        break;

      case "dtmf":
        log("bridge", `caller pressed ${e.digit}`);
        break;

      case "stop":
        this.shutdown("telnyx-stop");
        break;

      case "error":
        warn("bridge", `telnyx stream error ${e.code} ${e.title}`, e.detail);
        break;
    }
  }

  private onAssistantAudio(b64: string, itemId: string | undefined): void {
    if (!this.telnyx) return;
    if (itemId && itemId !== this.latestAssistantItemId) {
      this.latestAssistantItemId = itemId;
      this.assistantTurnStartMs = this.callerAudioMs;
    }
    this.telnyx.sendMedia(b64);
  }

  private onCallerSpeechStarted(): void {
    if (!this.telnyx) return;
    // Flush whatever Telnyx hasn't played yet so the caller doesn't keep
    // hearing the AI talk over them.
    this.telnyx.sendClear();

    // Tell the server how much of the assistant turn was actually heard so
    // the model's transcript stays consistent.
    if (this.latestAssistantItemId !== null && this.assistantTurnStartMs !== null) {
      const heardMs = this.callerAudioMs - this.assistantTurnStartMs;
      this.openai.truncateAssistantItem(this.latestAssistantItemId, heardMs);
    }

    this.latestAssistantItemId = null;
    this.assistantTurnStartMs = null;
  }

  private async onFunctionCall(call: {
    name: string;
    callId: string;
    arguments: string;
  }): Promise<void> {
    log("bridge", `tool call ${call.name} args=${call.arguments}`);
    const output = await dispatchTool(call.name, call.arguments, {
      todosFile: this.cfg.todosFile,
    });
    this.openai.submitFunctionResult(call.callId, output);
  }

  private estimateMsFromBase64(b64: string): number {
    // 4 base64 chars = 3 bytes. PCMU @ 8 kHz = 8 bytes/ms.
    const bytes = Math.floor((b64.length * 3) / 4);
    return bytes / 8;
  }

  private shutdown(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    log("bridge", `shutting down (${reason}) call=${this.callControlId ?? "?"}`);
    this.openai.close();
    this.telnyx?.close(reason);
    this.telnyx = null;
    this.onEnd();
  }
}
