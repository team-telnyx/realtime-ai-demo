/**
 * Definition only — the actual hangup happens in CallSession via the
 * onEndCall callback the dispatcher receives, because hanging up needs the
 * Telnyx call_control_id and API key that the bridge owns.
 *
 * Important UX detail: the model is instructed to say a brief farewell in
 * the SAME response in which it calls this tool. Telnyx queues that
 * farewell audio. The bridge then sends a Telnyx "mark" frame which
 * Telnyx returns once playback drains past the queued audio — that's the
 * trigger to actually hang up. Otherwise the goodbye gets cut off.
 */
export const END_CALL_TOOL = {
  type: "function" as const,
  name: "end_call",
  description:
    "End the phone call. Use this ONLY after the user has clearly indicated " +
    "they want to end the conversation (e.g. 'goodbye', 'thanks, that's all', " +
    "'I'm done'). You MUST first say a brief farewell in the same response, " +
    "then call this tool. The system will hang up only after your farewell " +
    "audio finishes playing. Do NOT call this if the user is still asking " +
    "questions or hasn't acknowledged ending the conversation.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
};
