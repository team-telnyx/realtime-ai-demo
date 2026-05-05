/**
 * Minimal parser for the JSON envelope Telnyx posts to our webhook URL.
 * We don't verify signatures here — for the PoC we trust the tunnel.
 * Real deployments should verify Ed25519 (Telnyx-Signature-Ed25519-*).
 */
export interface TelnyxWebhookEvent {
  event_type: string;
  id: string;
  occurred_at: string;
  payload: {
    call_control_id?: string;
    call_leg_id?: string;
    call_session_id?: string;
    client_state?: string;
    state?: string;
    hangup_cause?: string;
    [k: string]: unknown;
  };
}

export interface TelnyxWebhookEnvelope {
  data: TelnyxWebhookEvent;
  meta?: { attempt?: number; delivered_to?: string };
}

export function parseTelnyxWebhook(body: string): TelnyxWebhookEvent | null {
  try {
    const parsed = JSON.parse(body) as TelnyxWebhookEnvelope;
    if (parsed?.data?.event_type) return parsed.data;
    return null;
  } catch {
    return null;
  }
}
