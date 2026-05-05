import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const GET_TODOS_TOOL = {
  type: "function" as const,
  name: "get_todos_for_today",
  description:
    "Returns the user's TODO list for today as a single markdown string. " +
    "Call this whenever the user asks about their todos, tasks, agenda, or what they need to do today. " +
    "Read the result carefully and summarize it for the user in natural conversational speech — do NOT read markdown syntax aloud.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
};

export interface ToolDispatchContext {
  todosFile: string;
}

export async function dispatchTool(
  name: string,
  rawArgs: string,
  ctx: ToolDispatchContext,
): Promise<string> {
  switch (name) {
    case "get_todos_for_today":
      return await readTodos(ctx.todosFile);
    default:
      return JSON.stringify({ error: `unknown tool: ${name}` });
  }
}

async function readTodos(file: string): Promise<string> {
  const path = resolve(process.cwd(), file);
  try {
    const contents = await readFile(path, "utf8");
    return JSON.stringify({ todos_markdown: contents });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return JSON.stringify({ error: `could not read ${path}: ${message}` });
  }
}
