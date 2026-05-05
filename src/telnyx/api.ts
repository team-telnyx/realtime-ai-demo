import { randomUUID } from "node:crypto";
import { log, err } from "../log.js";
import type { CodecProfile } from "../codecs.js";

const TELNYX_API = "https://api.telnyx.com/v2";

export interface DialOptions {
  apiKey: string;
  connectionId: string;
  to: string;
  from: string;
  streamUrl: string;
  streamAuthToken: string;
  codec: CodecProfile;
  /** base64-encoded string round-tripped through call.* webhooks. */
  clientState?: string;
}

export interface DialResult {
  callControlId: string;
  callLegId: string;
  callSessionId: string;
}

/**
 * POST /v2/calls — places an outbound call with bidirectional media streaming
 * configured on the dial, so Telnyx opens our WebSocket as soon as the call
 * connects (no separate streaming_start round-trip needed).
 *
 * Codec selection is delegated to the caller via opts.codec; both the inbound
 * stream codec and the bidirectional reverse codec are pinned to that profile
 * so the wire format stays consistent in both directions.
 */
export async function dial(opts: DialOptions): Promise<DialResult> {
  const body = {
    connection_id: opts.connectionId,
    to: opts.to,
    from: opts.from,
    stream_url: opts.streamUrl,
    stream_track: "inbound_track",
    stream_codec: opts.codec.telnyx.streamCodec,
    stream_bidirectional_mode: "rtp",
    stream_bidirectional_codec: opts.codec.telnyx.streamBidirectionalCodec,
    stream_bidirectional_sampling_rate:
      opts.codec.telnyx.streamBidirectionalSamplingRate,
    // For a single-leg outbound call there is no "opposite" leg — the callee
    // IS the leg the stream was set up on — so audio must target "self" or
    // it gets routed to a leg that doesn't exist and is silently dropped.
    stream_bidirectional_target_legs: "self",
    stream_auth_token: opts.streamAuthToken,
    client_state: opts.clientState,
    command_id: randomUUID(),
    answering_machine_detection: "disabled",
  };
  log(
    "telnyx",
    `dial requested codec=${opts.codec.telnyx.streamCodec}@${opts.codec.telnyx.streamBidirectionalSamplingRate}`,
  );

  const res = await fetch(`${TELNYX_API}/calls`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    err("telnyx", `dial failed: ${res.status} ${res.statusText}`, text);
    throw new Error(`Telnyx dial failed (${res.status}): ${text}`);
  }

  const data = (await res.json()) as {
    data: {
      call_control_id: string;
      call_leg_id: string;
      call_session_id: string;
    };
  };

  log("telnyx", `dial accepted call_control_id=${data.data.call_control_id}`);

  return {
    callControlId: data.data.call_control_id,
    callLegId: data.data.call_leg_id,
    callSessionId: data.data.call_session_id,
  };
}

export interface HangupOptions {
  apiKey: string;
  callControlId: string;
}

/** POST /v2/calls/{id}/actions/hangup. 422 is fine — it means the call was
 *  already torn down (e.g. caller hung up first). */
export async function hangup(opts: HangupOptions): Promise<void> {
  const res = await fetch(
    `${TELNYX_API}/calls/${encodeURIComponent(opts.callControlId)}/actions/hangup`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ command_id: randomUUID() }),
    },
  );
  if (!res.ok && res.status !== 422) {
    const text = await res.text();
    err("telnyx", `hangup failed: ${res.status}`, text);
  }
}
