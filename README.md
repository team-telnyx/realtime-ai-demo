# telnyx-realtime-ai-demo

A working proof-of-concept that places an outbound call through **Telnyx**,
bridges its audio to **OpenAI's Realtime API** (`gpt-realtime-1.5`), and
lets the model answer caller questions like *"what are my todos for
today?"* by calling a **server-side tool** that reads `todos.md` from disk.

```
+------+   PSTN    +--------+   WSS   +------------+   WSS    +--------+
| User | <-------> | Telnyx | <-----> |  this app  | <------> | OpenAI |
+------+           +--------+         +------------+          +--------+
                                             |
                                             v
                                        todos.md (tool)
```

The tool runs **in this process**, not on OpenAI's side. When the model
emits a `function_call` event, the bridge reads `todos.md`, returns the
result via `conversation.item.create` + `response.create`, and the model
speaks the answer.

---

## Quick start

```sh
pnpm install
cp .env.example .env       # fill in TELNYX_*, OPENAI_API_KEY, NGROK_*
pnpm watch                 # boots server, opens ngrok tunnel, prints URL
# in another terminal:
pnpm call +13125550123     # default narrowband
pnpm call +13125550123 --codec l16   # wideband HD voice
```

Pick up the phone, ask *"what are my todos for today?"*, and the model will
call the `get_todos_for_today` tool, read the file, and read it back to
you.

Edit `todos.md` while the server is running — the next tool call sees the
new contents (no restart needed).

---

## Setup

### 1. Environment

Copy `.env.example` to `.env` and fill in:

| Variable | Where to get it |
|---|---|
| `TELNYX_API_KEY` | https://portal.telnyx.com → Auth → API Keys |
| `TELNYX_CONNECTION_ID` | Voice → Programmable Voice → Call Control Apps |
| `TELNYX_FROM_NUMBER` | A Telnyx number you own, in E.164 (`+1…`) |
| `OPENAI_API_KEY` | https://platform.openai.com/api-keys |
| `OPENAI_REALTIME_MODEL` | defaults to `gpt-realtime-1.5` |
| `OPENAI_REALTIME_VOICE` | `alloy`, `marin`, `cedar`, etc. (default `marin`) |
| `NGROK_AUTHTOKEN` | auto-discovered from your ngrok CLI config if absent |
| `NGROK_DOMAIN` | optional reserved domain; URL becomes stable across restarts |
| `PORT` | defaults to `3000` |

### 2. Telnyx Call Control App webhook

In **Telnyx Mission Control** → Voice → Programmable Voice → Call Control
Apps → your app, set the webhook URL to the **public ngrok URL the server
prints on boot, plus the path `/webhook`**.

If you set `NGROK_DOMAIN`, the URL is stable forever — paste it once and
forget. Otherwise, ngrok hands you a fresh random subdomain on every boot
and you'll need to re-paste each time.

### 3. Run

```sh
pnpm dev          # one-shot run
pnpm watch        # auto-restart on file changes (recommended for dev)
pnpm debug        # waits for a debugger on :9229 before starting
pnpm debug:attach # runs immediately, debugger can attach on :9229
```

The server prints its public URL, the exact `/webhook` URL to paste into
the Telnyx portal, and the trigger command to place a call.

---

## Features

- **CLI-driven outbound calls.** `pnpm call +1…` posts to a long-running
  local server that holds the ngrok tunnel; you can iterate on code
  without re-establishing the tunnel between calls.
- **Server-side tool calls.** OpenAI's `function_call` events route to a
  local dispatcher; tool implementations stay on your machine and never
  see OpenAI.
- **Two codec profiles** picked at call time via `--codec`:
  - `pcmu` (default) — PCMU 8 kHz end-to-end, pure base64 passthrough,
    zero CPU cost in the bridge.
  - `l16` — wideband: Telnyx L16 16 kHz ↔ OpenAI pcm16 24 kHz, with
    libsamplerate-js (WASM) doing 16↔24 kHz resampling per call.
- **Barge-in.** When the caller starts speaking, we send `clear` to
  Telnyx (flushes queued playback) and `conversation.item.truncate` to
  OpenAI (keeps the model's transcript consistent with what was actually
  heard, capped at the assistant item's real audio length).
- **Verification logs on every call boot:**
  - The codec/rate Telnyx says it delivered (compared to what we asked
    for; warns loudly on a downgrade).
  - The audio format OpenAI echoes back in `session.updated` (compared
    to what we requested).
  - Per-turn: how many audio deltas, how many bytes, how many ms.
- **Audio capture & offline diagnostics.** `CAPTURE_AUDIO=1 pnpm watch`
  dumps every audio frame at every stage of the pipeline; a CLI tool
  wraps the dumps in WAV headers so you can listen and debug by ear.
- **VS Code debug profiles.** `.vscode/launch.json` ships four
  configurations: launch, watch+launch, attach-to-running, and a "Trigger
  call" config that prompts for a phone number.
- **ngrok integrated.** Tunnel comes up automatically on boot; the
  authtoken is auto-discovered from `~/Library/Application
  Support/ngrok/ngrok.yml` if you've already run `ngrok config
  add-authtoken`. Optional reserved domain via `NGROK_DOMAIN`.

---

## Codec selection

```sh
pnpm call +13125550123                   # default pcmu
pnpm call +13125550123 --codec l16       # wideband
```

| Aspect | `pcmu` | `l16` |
|---|---|---|
| Telnyx wire | PCMU 8 kHz | L16 16 kHz |
| OpenAI wire | `audio/pcmu` | `audio/pcm` rate 24000 |
| Transcoding | none — base64 passthrough | resample 16↔24 kHz both ways |
| CPU per call | trivial | one libsamplerate-js instance per direction |
| Quality | phone narrowband | wideband (audibly better consonants/numbers) |

**Reality check:** the audible quality cap is the **PSTN segment**, not
your codec choice. On a typical mobile→PSTN call the carrier path is
narrowband regardless. Wideband pays off most clearly on direct
SIP-to-SIP calls or HD-voice routes, and on the model's *listening*
fidelity (cleaner consonants → better transcription on names/numbers).

---

## Debugging

### VS Code

`.vscode/launch.json` has four configurations:

- **Run server (tsx)** — launch with the integrated debugger.
- **Run server (watch + reload)** — same, with `tsx watch`.
- **Attach to running --inspect (port 9229)** — pair with `pnpm
  debug:attach` running in a terminal.
- **Trigger call (CLI)** — prompts for a phone number, runs the trigger
  CLI against the local server.

Useful breakpoint locations:

- `src/bridge/session.ts` — audio bridging and barge-in logic.
- `src/openai/realtime.ts` — every server event from OpenAI flows through
  `handleServerEvent`.
- `src/telnyx/media-stream.ts` — every Telnyx WS frame is parsed here.

### Audio capture (offline diagnostics)

When something sounds wrong on a call, capture every audio frame at every
stage of the pipeline and listen to each:

```sh
CAPTURE_AUDIO=1 pnpm watch        # then place a call
pnpm dump-to-wavs                 # auto-picks the most recent dump
open dumps/<latest>/wavs/         # play them in any audio app
```

Per call, the dumper writes four `.raw` files:

| File | Bytes |
|---|---|
| `caller-from-telnyx.raw` | What Telnyx sent us (LE pcm16 16k for L16; PCMU 8k for pcmu) |
| `caller-to-openai.raw` | What we forwarded to OpenAI |
| `ai-from-openai.raw` | What OpenAI returned |
| `ai-to-telnyx.raw` | What we sent back to Telnyx |

`pnpm dump-to-wavs` writes WAV files for each, **in both LE and BE
renderings**, so endianness and rate assumptions can be verified by ear:
whichever rendering sounds clean tells you the real byte order on that
wire.

This workflow is how we discovered Telnyx ships L16 in little-endian on
the WebSocket (despite the RTP convention being big-endian).

---

## Project layout

```
src/
  index.ts                CLI entry; boots server + ngrok and prints URLs
  config.ts               env loading + validation
  log.ts                  tiny structured logger
  ngrok.ts                programmatic ngrok tunnel + authtoken auto-discovery
  server.ts               HTTP + WS server: /webhook, /start-call, /media-stream upgrade
  codecs.ts               single source of truth for per-codec wire config
  cli/
    call.ts               `pnpm call +1... [--codec pcmu|l16]` — POSTs to /start-call
  telnyx/
    api.ts                POST /v2/calls and /actions/hangup
    webhook.ts            JSON envelope parser for call.* events
    media-stream.ts       parse Telnyx WS frames, build outbound media/mark/clear
  openai/
    realtime.ts           WS client for OpenAI Realtime; session.update + dispatch
  bridge/
    session.ts            per-call state; wires Telnyx WS <-> OpenAI WS, barge-in
  audio/
    resample.ts           libsamplerate-js wrapper (Int16 in/out, streaming-safe)
    wire.ts               base64 ↔ Int16Array (LE and BE variants)
    capture.ts            opt-in raw-frame dumper for offline debugging
  tools/
    todos.ts              get_todos_for_today tool definition + dispatcher
tools/
  raw-to-wav.ts           wrap any raw int16 dump in a WAV header
  dump-to-wavs.ts         convert a whole dumps/<call>/ directory to WAVs
todos.md                  data the tool reads
```

---

## How it works (architecture)

### Two WebSockets per call

The Node process is the WS **server** for Telnyx (Telnyx upgrades into
`/media-stream`) and the WS **client** for OpenAI (we open out to
`wss://api.openai.com/v1/realtime`). One `CallSession` (in
`src/bridge/session.ts`) owns both sockets and shuffles bytes between
them — caller audio left-to-right, AI audio right-to-left, function calls
and barge-in events flowing through the OpenAI side.

The `/webhook` HTTP route is unrelated to audio — it receives Telnyx's
call-event POSTs (`call.answered`, `call.hangup`, `streaming.started`).

### Function calling has no extra HTTP hop

Tools are negotiated on the OpenAI WebSocket itself:

1. On `session.update`, we send tool definitions (just the JSON schema —
   not source code).
2. The model decides to invoke a tool and sends `function_call` over the
   WS.
3. We execute the tool locally (read `todos.md`).
4. We send the result back over the same WS (`function_call_output`).
5. The model continues its turn with the new context.

OpenAI never reaches into your filesystem.

### Codec selection routes through one map

`src/codecs.ts` defines a `CodecProfile` for each supported codec (Telnyx
fields, OpenAI session.audio.format, bytes-per-ms on each wire, expected
`start.media_format`). Every audio-aware module reads from this map —
there are no `if codec === 'l16'` branches scattered through the code, so
adding a new codec is a single new entry plus a new resampler instance if
its rate doesn't match OpenAI's.

### Per-call resamplers (L16 only)

For wideband calls, `CallSession.initResamplers()` creates two
`Int16Resampler` instances (16→24 inbound, 24→16 outbound) backed by
[libsamplerate-js](https://github.com/aolsenjazz/libsamplerate-js) — a
WASM port of Secret Rabbit Code. Each resampler keeps its FIR filter
delay-line state across `process()` calls so chunk boundaries don't click.
WASM init is async (~few ms); a small handful of caller frames may be
dropped during this window.

### Barge-in

When OpenAI emits `input_audio_buffer.speech_started`:

1. Send `{event:"clear"}` to Telnyx — flushes queued playback so the AI
   stops talking over the caller.
2. Compute `heardMs = min(callerAudioMs - assistantTurnStartMs,
   currentAssistantItemMs)` — wall-clock since the AI started speaking,
   capped at the actual length of audio the model produced.
3. Send `conversation.item.truncate` to OpenAI with `audio_end_ms =
   heardMs` — keeps the model's transcript consistent with what the
   caller actually heard.

---

## What's intentionally NOT in this PoC

- Telnyx Ed25519 webhook signature verification (we trust the tunnel).
- Concurrent calls beyond what one process can handle.
- Reconnect / retry logic on either WebSocket.
- Recording, persistence, observability.
- Tests (manual smoke is the gate; `pnpm dump-to-wavs` is the diagnostic).

---

## Verified API decisions (May 2026)

These bit us during development; future maintainers might appreciate the
heads-up:

- **OpenAI Realtime is GA.** No `OpenAI-Beta` header on the WS.
- **Audio config nests under `session.audio.{input,output}.format`** with
  `{ type: "audio/pcmu" }` or `{ type: "audio/pcm", rate: 24000 }`. The
  flat `input_audio_format: "g711_ulaw"` shape no longer works.
- **Server audio comes back as `response.output_audio.delta`**, not
  `response.audio.delta`.
- **OpenAI's `pcm16` is hard-pinned at 24 kHz minimum.** Lower rates are
  rejected with `integer_below_min_value`. There's no way to avoid
  resampling for the L16 wideband path.
- **Telnyx preserves query parameters** on the WS upgrade, so we put the
  per-call auth token in `?token=…` on the `stream_url`.
- **`stream_bidirectional_mode` must be `rtp`** for AI bridging (`mp3`
  is the default and is the wrong fit).
- **`stream_bidirectional_target_legs` should be `self`** for outbound
  API-initiated calls — `opposite` (the default) silently routes audio to
  a leg that doesn't exist.
- **Telnyx ships L16 in little-endian** on the WebSocket, despite RFC
  3551 specifying network byte order for L16 RTP. Confirmed empirically
  via the dump-and-listen workflow.
- **For PCMU at 8 kHz**, the Telnyx payload is base64 of raw mu-law
  samples (no RTP headers); 20 ms = 160 bytes pre-base64.
