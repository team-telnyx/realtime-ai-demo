import type { WebSocket } from "ws";
import { log, warn, err } from "../log.js";
import {
  attachTelnyxStream,
  type MediaStreamEvent,
  type TelnyxStreamSender,
} from "../telnyx/media-stream.js";
import { OpenAIRealtimeClient } from "../openai/realtime.js";
import { dispatchTool } from "../tools/todos.js";
import type { AppConfig } from "../config.js";
import type { CodecProfile } from "../codecs.js";
import { Int16Resampler } from "../audio/resample.js";
import { b64LEtoInt16, int16toB64LE } from "../audio/wire.js";
import { type FrameDumper, maybeCreateDumper } from "../audio/capture.js";

/**
 * One CallSession per phone call. Wires the Telnyx media WS together with a
 * fresh OpenAI Realtime WS, owns the per-call state needed for barge-in
 * (track the latest assistant item id and the audio-clock to send a
 * truncate event), and tears both sides down on hangup.
 *
 * For the L16 wideband codec, also owns two libsamplerate-js resamplers —
 * one upsampling 16 → 24 kHz (caller → OpenAI) and one downsampling
 * 24 → 16 kHz (OpenAI → caller). They're constructed asynchronously (WASM
 * init is async); audio frames that arrive before the resamplers are ready
 * are dropped. In practice the WASM init takes ~ a few ms, well before the
 * first inbound media frame.
 */
export class CallSession {
  private telnyx: TelnyxStreamSender | null = null;
  private openai: OpenAIRealtimeClient;
  private streamId: string | null = null;
  private callControlId: string | null = null;
  private latestAssistantItemId: string | null = null;
  private callerAudioMs = 0;
  private assistantTurnStartMs: number | null = null;
  /** Cumulative ms of audio OpenAI has actually generated for the current
   *  assistant item. Used to cap the audio_end_ms we send on truncate so we
   *  never claim the caller heard more than the model produced. */
  private currentAssistantItemMs = 0;
  private upToOpenAI: Int16Resampler | null = null;
  private downToTelnyx: Int16Resampler | null = null;
  private resamplersReady = false;
  private droppedBeforeReady = 0;
  private dumper: FrameDumper | null = null;
  private closed = false;

  constructor(
    private readonly cfg: AppConfig,
    private readonly codec: CodecProfile,
    telnyxWs: WebSocket,
    private readonly onEnd: () => void,
  ) {
    if (codec.wideband) {
      this.initResamplers().catch((e) => {
        err("bridge", "resampler init failed", e);
        this.shutdown("resampler-init-failed");
      });
    } else {
      this.resamplersReady = true;
    }

    this.openai = new OpenAIRealtimeClient({
      apiKey: cfg.openai.apiKey,
      model: cfg.openai.model,
      voice: cfg.openai.voice,
      codec,
      onAudioDelta: (b64, itemId) => this.onAssistantAudio(b64, itemId),
      onSpeechStarted: () => this.onCallerSpeechStarted(),
      onFunctionCall: (c) => this.onFunctionCall(c),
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

  private async initResamplers(): Promise<void> {
    const [up, down] = await Promise.all([
      Int16Resampler.create(16000, 24000),
      Int16Resampler.create(24000, 16000),
    ]);
    if (this.closed) {
      up.destroy();
      down.destroy();
      return;
    }
    this.upToOpenAI = up;
    this.downToTelnyx = down;
    this.resamplersReady = true;
    log(
      "bridge",
      `resamplers ready (dropped ${this.droppedBeforeReady} frames during init)`,
    );
  }

  private onTelnyxEvent(e: MediaStreamEvent): void {
    switch (e.kind) {
      case "start": {
        this.streamId = e.streamId;
        this.callControlId = e.callControlId;
        this.dumper = maybeCreateDumper(e.callControlId.replace(/[^A-Za-z0-9]/g, ""));
        const expected = this.codec.expectedTelnyxStart;
        const got = `${e.mediaFormat.encoding}/${e.mediaFormat.sampleRate}`;
        const want = `${expected.encoding}/${expected.sampleRate}`;
        log(
          "bridge",
          `stream open call=${e.callControlId} from=${e.from} to=${e.to} fmt=${got} (requested ${want})`,
        );
        if (
          e.mediaFormat.encoding !== expected.encoding ||
          e.mediaFormat.sampleRate !== expected.sampleRate
        ) {
          warn(
            "bridge",
            `Telnyx delivered ${got} but we asked for ${want} — carrier or Telnyx downgraded the stream. Audio will be wrong unless we adapt.`,
          );
        }
        this.openai.greetIfNeeded();
        break;
      }

      case "media":
        if (e.track === "inbound" || e.track === "inbound_track") {
          this.callerAudioMs += this.estimateMsFromBase64(e.payloadBase64);
        }
        if (this.dumper) {
          this.dumper.write(
            "caller-from-telnyx.raw",
            Buffer.from(e.payloadBase64, "base64"),
          );
        }
        if (this.openai.isReady()) {
          const forOpenAI = this.transformInbound(e.payloadBase64);
          if (forOpenAI !== null) {
            if (this.dumper) {
              this.dumper.write(
                "caller-to-openai.raw",
                Buffer.from(forOpenAI, "base64"),
              );
            }
            this.openai.appendInputAudio(forOpenAI);
          }
        }
        break;

      case "mark":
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
      this.currentAssistantItemMs = 0;
    }
    // Track how much audio OpenAI has produced for this item so far.
    const bytes = Math.floor((b64.length * 3) / 4);
    this.currentAssistantItemMs += bytes / this.codec.openaiBytesPerMs;
    if (this.dumper) {
      this.dumper.write("ai-from-openai.raw", Buffer.from(b64, "base64"));
    }
    const forTelnyx = this.transformOutbound(b64);
    if (forTelnyx !== null) {
      if (this.dumper) {
        this.dumper.write("ai-to-telnyx.raw", Buffer.from(forTelnyx, "base64"));
      }
      this.telnyx.sendMedia(forTelnyx);
    }
  }

  /** Telnyx → OpenAI: PCMU passthrough, or L16 16k → pcm16 24k.
   *  Telnyx ships L16 in LE on the WebSocket (verified empirically — RFC
   *  3551 says BE for RTP, but Telnyx evidently normalizes on the WS),
   *  same as OpenAI's pcm16, so the only transform is the rate change. */
  private transformInbound(b64FromTelnyx: string): string | null {
    if (!this.codec.wideband) return b64FromTelnyx;
    if (!this.resamplersReady || !this.upToOpenAI) {
      this.droppedBeforeReady++;
      return null;
    }
    const samples16k = b64LEtoInt16(b64FromTelnyx);
    const samples24k = this.upToOpenAI.process(samples16k);
    return int16toB64LE(samples24k);
  }

  /** OpenAI → Telnyx: PCMU passthrough, or pcm16 24k → L16 16k. Both LE. */
  private transformOutbound(b64FromOpenAI: string): string | null {
    if (!this.codec.wideband) return b64FromOpenAI;
    if (!this.resamplersReady || !this.downToTelnyx) return null;
    const samples24k = b64LEtoInt16(b64FromOpenAI);
    const samples16k = this.downToTelnyx.process(samples24k);
    return int16toB64LE(samples16k);
  }

  private onCallerSpeechStarted(): void {
    if (!this.telnyx) return;
    this.telnyx.sendClear();
    if (this.latestAssistantItemId !== null && this.assistantTurnStartMs !== null) {
      // Wall-clock since the assistant turn started, capped at the actual
      // length of audio the model produced — otherwise OpenAI rejects the
      // truncate ("Audio content of Xms is already shorter than Yms").
      const wallMs = this.callerAudioMs - this.assistantTurnStartMs;
      const heardMs = Math.min(wallMs, this.currentAssistantItemMs);
      if (heardMs > 0) {
        this.openai.truncateAssistantItem(this.latestAssistantItemId, heardMs);
      }
    }
    this.latestAssistantItemId = null;
    this.assistantTurnStartMs = null;
    this.currentAssistantItemMs = 0;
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
    const bytes = Math.floor((b64.length * 3) / 4);
    return bytes / this.codec.bytesPerMs;
  }

  private shutdown(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    log("bridge", `shutting down (${reason}) call=${this.callControlId ?? "?"}`);
    this.openai.close();
    this.telnyx?.close(reason);
    this.telnyx = null;
    this.upToOpenAI?.destroy();
    this.downToTelnyx?.destroy();
    this.upToOpenAI = null;
    this.downToTelnyx = null;
    this.dumper?.close();
    this.dumper = null;
    this.onEnd();
  }
}
