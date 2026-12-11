import type { JsonValue } from "../../shared/contracts/index.ts";

export interface AgentContextSource {
  kind: "user_message" | "context_event" | "task_context_mark";
  sourceId: string;
  content: string;
}

export interface AgentContext {
  sessionId: string;
  taskId?: string;
  sources: readonly AgentContextSource[];
}

export interface ToolRequest {
  callId: string;
  name: string;
  arguments: JsonValue;
}

export type ModelStreamItem =
  | { type: "text_delta"; text: string }
  | { type: "tool_request"; request: ToolRequest }
  | { type: "completed" };

export interface ModelRequest {
  model: string;
  instructions: string;
  context: AgentContext;
  tools: readonly ToolDefinition[];
  toolHistory: readonly ToolInteraction[];
  signal: AbortSignal;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: JsonValue;
}

export interface ToolResult {
  callId: string;
  name: string;
  result: JsonValue;
}

export interface ToolInteraction {
  request: ToolRequest;
  result: ToolResult;
}

export interface ModelPort {
  stream(request: ModelRequest): AsyncIterable<ModelStreamItem>;
}

export interface ToolDispatcherPort {
  definitions(): readonly ToolDefinition[];
  dispatch(request: ToolRequest, signal: AbortSignal): Promise<JsonValue>;
}

export interface AgentEventPort {
  append(event: AgentEvent): Promise<void>;
}

export interface AgentEvent {
  sessionId: string;
  taskId?: string;
  runId: string;
  source: "user" | "model" | "tool" | "agent";
  eventType: string;
  payload: JsonValue;
}

export interface AgentRunStatePort {
  getState(sessionId: string, taskId?: string): Promise<"active" | "paused" | "interrupted" | "ended">;
}

export interface AgentLoopOptions {
  model: ModelPort;
  tools: ToolDispatcherPort;
  events: AgentEventPort;
  state: AgentRunStatePort;
  modelName: string;
  instructions: string;
  maxTurns?: number;
}

export interface AgentTurnInput {
  sessionId: string;
  taskId?: string;
  runId: string;
  userMessage: string;
  context: readonly AgentContextSource[];
  signal?: AbortSignal;
}

export type AgentTurnResult =
  | { status: "completed"; text: string }
  | { status: "paused" | "interrupted" | "ended"; text: string }
  | { status: "turn_limit"; text: string }
  | { status: "cancelled"; text: string };
