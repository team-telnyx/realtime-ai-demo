import { GET_TODOS_TOOL, readTodos } from "./todos.js";
import { END_CALL_TOOL } from "./end-call.js";

/** All tool definitions advertised to OpenAI in `session.update.tools`. */
export const TOOLS = [GET_TODOS_TOOL, END_CALL_TOOL];

export interface ToolDispatchContext {
  todosFile: string;
  /** Invoked when the model calls end_call; the bridge handles the actual
   *  hangup so it can drain queued audio first via a Telnyx mark. */
  onEndCall: () => void;
}

export interface ToolResult {
  /** JSON string returned to OpenAI as the function_call_output. */
  output: string;
  /** When true, the bridge will NOT send response.create after submitting
   *  the result. Used by end_call so the model doesn't generate another
   *  response while we're tearing the call down. */
  suppressNextResponse?: boolean;
}

export async function dispatchTool(
  name: string,
  _rawArgs: string,
  ctx: ToolDispatchContext,
): Promise<ToolResult> {
  switch (name) {
    case "get_todos_for_today":
      return { output: await readTodos(ctx.todosFile) };
    case "end_call":
      ctx.onEndCall();
      return {
        output: JSON.stringify({ status: "ending call" }),
        suppressNextResponse: true,
      };
    default:
      return { output: JSON.stringify({ error: `unknown tool: ${name}` }) };
  }
}
