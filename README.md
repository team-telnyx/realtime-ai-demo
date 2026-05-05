# telnyx-realtime-ai-demo

Place a Telnyx outbound call, bridge its audio to OpenAI's Realtime API
(`gpt-realtime-1.5`), and let the model answer "what are my todos?" by
calling a server-side tool that reads `todos.md` from disk.

```
+------+   PSTN    +--------+   WSS   +------------+   WSS    +--------+
| User | <-------> | Telnyx | <-----> |  this app  | <------> | OpenAI |
+------+           +--------+         +------------+          +--------+
                                            |
                                            v
                                       todos.md (tool)
```

Audio is **PCMU 8 kHz** end to end so frames pass through both WebSockets
without resampling.

## Setup

1. Copy env and fill in your keys:
   ```sh
   cp .env.example .env
   ```
   Required: `TELNYX_API_KEY`, `TELNYX_CONNECTION_ID`, `TELNYX_FROM_NUMBER`,
   `OPENAI_API_KEY`, `NGROK_AUTHTOKEN`.

2. Install deps:
   ```sh
   pnpm install
   ```

3. In the **Telnyx Mission Control Portal** → Voice → Programmable Voice →
   Call Control Apps → your app → set the webhook URL to the public ngrok
   URL the server prints on boot (with path `/webhook`). Reset it whenever
   ngrok hands you a new random subdomain (or set `NGROK_DOMAIN` to a
   reserved domain to keep it stable).

## Run

Start the server (ngrok comes up automatically):

```sh
pnpm dev          # one-shot
pnpm watch        # auto-restart on file changes
pnpm debug        # waits for a debugger on :9229 before starting
pnpm debug:attach # runs immediately, debugger can attach on :9229
```

The server prints its public URL plus the exact webhook URL to paste into
the Telnyx portal.

In a separate terminal, place a call:

```sh
pnpm call +13125550123
```

Pick up the phone, ask "what are my todos for today?", and the model will
call the `get_todos_for_today` tool, read `todos.md`, and read the list
back.

Edit `todos.md` while the server is running — the next tool call sees the
new file (no restart needed).

## Debugging

`.vscode/launch.json` ships four configurations:

- **Run server (tsx)** — launch the server with the integrated debugger.
- **Run server (watch + reload)** — same, with `tsx watch`.
- **Attach to running --inspect (port 9229)** — pair with
  `pnpm debug:attach` running in a terminal.
- **Trigger call (CLI)** — VS Code prompts for the phone number, then runs
  the trigger CLI against the local server.

Set breakpoints in `src/bridge/session.ts` to step through audio bridging,
or in `src/openai/realtime.ts` / `src/telnyx/media-stream.ts` to inspect
wire-level events.

## Project layout

```
src/
  index.ts                CLI entry; boots server + ngrok and prints URLs
  config.ts               env loading + validation
  log.ts                  tiny structured logger
  ngrok.ts                programmatic ngrok tunnel
  server.ts               HTTP + WS server: /webhook, /start-call, /media-stream upgrade
  cli/
    call.ts               `pnpm call +1...` — POSTs to /start-call
  telnyx/
    api.ts                POST /v2/calls and /actions/hangup
    webhook.ts            JSON envelope parser for call.* events
    media-stream.ts       parse Telnyx WS frames, build outbound media/mark/clear
  openai/
    realtime.ts           WS client for OpenAI Realtime; session.update + dispatch
  bridge/
    session.ts            per-call state; wires Telnyx WS <-> OpenAI WS, barge-in
  tools/
    todos.ts              get_todos_for_today tool definition + dispatcher
todos.md                  data the tool reads
```

## What's intentionally NOT in this PoC

- Telnyx Ed25519 webhook signature verification (we trust the tunnel).
- Concurrent calls beyond what one process can handle.
- Reconnect / retry logic on either WebSocket.
- Recording, persistence, observability.
- Tests (manual smoke is the gate).

## Verified API decisions (May 2026)

- OpenAI Realtime is GA — no `OpenAI-Beta` header.
- Audio config moved under `session.audio.{input,output}.format` with
  `{ type: "audio/pcmu" }`. `g711_ulaw` is the **old** flag and no longer
  works.
- Server audio comes back as `response.output_audio.delta`, not
  `response.audio.delta`.
- Telnyx **preserves query parameters** on the WS upgrade, so we put the
  per-call auth token in `?token=…` on the `stream_url`.
- `stream_bidirectional_mode: "rtp"` is required for AI bridging
  (`mp3` is the default and is the wrong fit).
- For PCMU at 8 kHz, the Telnyx payload is base64 of raw mu-law samples
  (no RTP headers); 20 ms = 160 bytes pre-base64.
