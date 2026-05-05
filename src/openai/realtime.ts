import WebSocket from "ws";
import { log, warn, err } from "../log.js";
import { TOOLS } from "../tools/index.js";
import type { CodecProfile } from "../codecs.js";

const OPENAI_REALTIME_URL = "wss://api.openai.com/v1/realtime";

const SYSTEM_INSTRUCTIONS = `You are a friendly, concise voice assistant on a phone call.
Keep replies short — one or two sentences — because the user is listening, not reading.
Greet the caller briefly when you first connect.

Tools:
- get_todos_for_today: When the user asks anything about their todos, tasks, list,
  agenda, or what they need to do today, ALWAYS call this tool first, then read
  the result conversationally. Never invent todos that aren't in the tool result.
- end_call: When the user has clearly indicated they want to end the conversation
  (e.g. "goodbye", "thanks, that's all", "I'm done"), say a brief farewell in the
  SAME response and then call end_call. The system hangs up after your farewell
  audio finishes playing. Do NOT call end_call if the user is still asking
  questions or hasn't acknowledged ending the conversation.`;

export interface OpenAIRealtimeOptions {
  apiKey: string;
  model: string;
  voice: string;
  codec: CodecProfile;
  onAudioDelta: (base64Pcmu: string, itemId: string | undefined) => void;
  onSpeechStarted: () => void;
  onFunctionCall: (call: {
    name: string;
    callId: string;
    arguments: string;
  }) => void;
  onSessionReady: () => void;
  onClose: () => void;
}

/**
 * Thin wrapper over the OpenAI Realtime WebSocket. Owns:
 *  - the session.update sent right after `session.created`
 *  - dispatch of inbound server events to the bridge
 *  - serializing client events (append audio, function_call_output, response.create)
 *
 * Audio formats are pinned to audio/pcmu both directions so we can pass Telnyx
 * media payloads through without resampling.
 */
export class OpenAIRealtimeClient {
  private ws: WebSocket;
  private sessionReady = false;
  private greeted = false;
  private opts: OpenAIRealtimeOptions;
  private deltaBytes = 0;
  private deltaCount = 0;

  constructor(opts: OpenAIRealtimeOptions) {
    this.opts = opts;
    const url = `${OPENAI_REALTIME_URL}?model=${encodeURIComponent(opts.model)}`;
    this.ws = new WebSocket(url, {
      headers: { Authorization: `Bearer ${opts.apiKey}` },
    });

    this.ws.on("open", () => log("openai", "ws connected"));
    this.ws.on("message", (data) =>
      this.handleServerEvent(data.toString("utf8")),
    );
    this.ws.on("close", (code, reason) => {
      log("openai", `ws closed code=${code} reason=${reason.toString()}`);
      this.opts.onClose();
    });
    this.ws.on("error", (e) => {
      err("openai", "ws error", e);
    });
  }

  isReady(): boolean {
    return this.sessionReady && this.ws.readyState === WebSocket.OPEN;
  }

  /**
   * Trigger the model's first greeting. Call this AFTER the Telnyx media WS
   * has signaled `start` so the audio doesn't get sent into a not-yet-playing
   * stream and dropped.
   */
  greetIfNeeded(): void {
    if (this.greeted) return;
    if (!this.sessionReady) return;
    this.greeted = true;
    log("openai", "asking model to greet");
    this.send({ type: "response.create" });
  }

  /** Push a chunk of caller PCMU audio into the user input buffer. */
  appendInputAudio(base64Pcmu: string): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    this.send({ type: "input_audio_buffer.append", audio: base64Pcmu });
  }

  /**
   * Reply to a function call the model emitted. Triggers a follow-up
   * response by default, unless `triggerResponse: false` is passed (used
   * when the bridge is about to hang up the call and another model turn
   * would just be wasted compute).
   */
  submitFunctionResult(
    callId: string,
    output: string,
    options: { triggerResponse?: boolean } = {},
  ): void {
    this.send({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output,
      },
    });
    if (options.triggerResponse !== false) {
      this.send({ type: "response.create" });
    }
  }

  /**
   * Tell the server to drop already-spoken-but-undelivered output for an
   * assistant turn. Call this on barge-in to keep the model's transcript in
   * sync with what the caller actually heard.
   */
  truncateAssistantItem(itemId: string, audioEndMs: number): void {
    this.send({
      type: "conversation.item.truncate",
      item_id: itemId,
      content_index: 0,
      audio_end_ms: Math.max(0, Math.floor(audioEndMs)),
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }

  private send(payload: object): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(payload));
  }

  private handleServerEvent(raw: string): void {
    let evt: { type?: string; [k: string]: unknown };
    try {
      evt = JSON.parse(raw) as typeof evt;
    } catch {
      warn("openai", `non-JSON message: ${raw.slice(0, 200)}`);
      return;
    }

    switch (evt.type) {
      case "session.created":
        this.sendInitialSessionUpdate();
        break;

      case "session.updated": {
        // Verify the audio format OpenAI actually accepted matches what we
        // requested. If the rate is silently coerced (e.g. we asked for
        // pcm@16k but the server forces 24k), this is where it shows up.
        const session = evt["session"] as
          | {
              audio?: {
                input?: { format?: unknown };
                output?: { format?: unknown };
              };
            }
          | undefined;
        const inputFmt = session?.audio?.input?.format;
        const outputFmt = session?.audio?.output?.format;
        const requestedJson = JSON.stringify(this.opts.codec.openaiFormat);
        const inputJson = JSON.stringify(inputFmt);
        const outputJson = JSON.stringify(outputFmt);
        log(
          "openai",
          `session ready; effective audio in=${inputJson} out=${outputJson}`,
        );
        if (inputJson !== requestedJson || outputJson !== requestedJson) {
          warn(
            "openai",
            `format mismatch! requested=${requestedJson} got input=${inputJson} output=${outputJson}`,
          );
        }
        this.sessionReady = true;
        this.opts.onSessionReady();
        break;
      }

      case "response.created":
        log("openai", "response.created — model started generating");
        break;

      case "response.output_audio.delta": {
        const delta = evt["delta"] as string | undefined;
        const itemId = evt["item_id"] as string | undefined;
        if (delta) {
          this.deltaCount++;
          this.deltaBytes += Math.floor((delta.length * 3) / 4);
          this.opts.onAudioDelta(delta, itemId);
        }
        break;
      }

      case "response.output_audio.done":
        log(
          "openai",
          `audio done — ${this.deltaCount} deltas, ~${this.deltaBytes} bytes (${Math.round(
            this.deltaBytes / this.opts.codec.openaiBytesPerMs,
          )} ms)`,
        );
        this.deltaCount = 0;
        this.deltaBytes = 0;
        break;

      case "input_audio_buffer.speech_started":
        this.opts.onSpeechStarted();
        break;

      case "response.done": {
        const response = evt["response"] as
          | {
              output?: Array<{
                type: string;
                name?: string;
                call_id?: string;
                arguments?: string;
              }>;
            }
          | undefined;
        for (const item of response?.output ?? []) {
          if (
            item.type === "function_call" &&
            typeof item.name === "string" &&
            typeof item.call_id === "string"
          ) {
            this.opts.onFunctionCall({
              name: item.name,
              callId: item.call_id,
              arguments: item.arguments ?? "{}",
            });
          }
        }
        break;
      }

      case "error":
        warn("openai", "server error", evt);
        break;

      default:
        // Useful for protocol exploration but very chatty; keep on debug only.
        // log("openai", `evt ${evt.type ?? "?"}`);
        break;
    }
  }

  private sendInitialSessionUpdate(): void {
    log(
      "openai",
      `session.update requested format=${JSON.stringify(this.opts.codec.openaiFormat)}`,
    );
    this.send({
      type: "session.update",
      session: {
        type: "realtime",
        model: this.opts.model,
        output_modalities: ["audio"],
        audio: {
          input: {
            format: this.opts.codec.openaiFormat,
            turn_detection: { type: "server_vad" },
          },
          output: {
            format: this.opts.codec.openaiFormat,
            voice: this.opts.voice,
          },
        },
        instructions: SYSTEM_INSTRUCTIONS,
        tools: TOOLS,
      },
    });
  }
}
