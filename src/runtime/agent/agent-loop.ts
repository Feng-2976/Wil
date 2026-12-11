import type { JsonValue } from "../../shared/contracts/index.ts";
import type {
  AgentContext, AgentEvent, AgentLoopOptions, AgentTurnInput, AgentTurnResult,
  ToolDefinition, ToolInteraction, ToolRequest,
} from "./ports.ts";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function json(value: unknown, depth = 0): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth > 64 || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.every((item) => json(item, depth + 1));
  return Object.getPrototypeOf(value) === Object.prototype
    && Object.values(value).every((item) => json(item, depth + 1));
}

function schemaMatches(value: JsonValue, schema: JsonValue, depth = 0): boolean {
  if (!record(schema) || depth > 32) return false;
  const type = schema.type;
  const validType = type === undefined
    || (type === "object" && record(value))
    || (type === "array" && Array.isArray(value))
    || (type === "string" && typeof value === "string")
    || (type === "number" && typeof value === "number")
    || (type === "integer" && typeof value === "number" && Number.isInteger(value))
    || (type === "boolean" && typeof value === "boolean")
    || (type === "null" && value === null);
  if (!validType) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) return false;
  if (record(value) && record(schema.properties)) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    if (required.some((key) => typeof key !== "string" || !(key in value))) return false;
    const properties = schema.properties;
    if (schema.additionalProperties === false && Object.keys(value).some((key) => !(key in properties))) return false;
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (key in value && (!json(propertySchema) || !schemaMatches(value[key] as JsonValue, propertySchema, depth + 1))) return false;
    }
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    if (!json(schema.items) || !value.every((item) => schemaMatches(item, schema.items as JsonValue, depth + 1))) return false;
  }
  if (typeof value === "string" && typeof schema.minLength === "number" && value.length < schema.minLength) return false;
  if (typeof value === "string" && typeof schema.maxLength === "number" && value.length > schema.maxLength) return false;
  if (typeof value === "number" && typeof schema.minimum === "number" && value < schema.minimum) return false;
  if (typeof value === "number" && typeof schema.maximum === "number" && value > schema.maximum) return false;
  return true;
}

function validRequest(request: ToolRequest, definitions: readonly ToolDefinition[]): ToolDefinition | undefined {
  if (!record(request) || typeof request.callId !== "string" || !IDENTIFIER.test(request.callId)
    || typeof request.name !== "string" || !record(request.arguments) || !json(request.arguments)) return undefined;
  const definition = definitions.find((candidate) => candidate.name === request.name);
  return definition !== undefined && schemaMatches(request.arguments, definition.parameters) ? definition : undefined;
}

function makeEvent(input: AgentTurnInput, source: AgentEvent["source"], eventType: string, payload: JsonValue): AgentEvent {
  return {
    sessionId: input.sessionId, ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
    runId: input.runId, source, eventType, payload,
  };
}

export class AgentLoop {
  constructor(private readonly options: AgentLoopOptions) {}

  async run(input: AgentTurnInput): Promise<AgentTurnResult> {
    const maxTurns = this.options.maxTurns ?? 8;
    if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) throw new RangeError("maxTurns must be a positive integer.");
    if (!IDENTIFIER.test(input.sessionId) || !IDENTIFIER.test(input.runId)
      || (input.taskId !== undefined && !IDENTIFIER.test(input.taskId))) throw new TypeError("Invalid Agent turn identifiers.");

    await this.options.events.append(makeEvent(input, "user", "agent.user_message", {
      text: input.userMessage, sourceIds: input.context.map((source) => source.sourceId),
    }));
    const context: AgentContext = {
      sessionId: input.sessionId, ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      sources: [...input.context, {
        kind: "user_message", sourceId: "message:" + input.runId, content: input.userMessage,
      }],
    };
    const text: string[] = [];
    let toolHistory: ToolInteraction[] = [];
    const signal = input.signal ?? new AbortController().signal;

    for (let turn = 1; turn <= maxTurns; turn += 1) {
      const state = await this.options.state.getState(input.sessionId, input.taskId);
      if (state !== "active") return { status: state, text: text.join("") };
      if (signal.aborted) return { status: "cancelled", text: text.join("") };
      const toolRequests: ToolRequest[] = [];
      let completed = false;
      try {
        for await (const item of this.options.model.stream({
          model: this.options.modelName, instructions: this.options.instructions,
          context, tools: this.options.tools.definitions(), toolHistory, signal,
        })) {
          if (item.type === "text_delta" && typeof item.text === "string") text.push(item.text);
          else if (item.type === "tool_request") toolRequests.push(item.request);
          else if (item.type === "completed") completed = true;
          else throw new TypeError("Invalid model stream item.");
        }
      } catch {
        if (signal.aborted) return { status: "cancelled", text: text.join("") };
        await this.options.events.append(makeEvent(input, "model", "agent.model_failed", { reason: "MODEL_REQUEST_FAILED" }));
        throw new Error("Model request failed.");
      }
      await this.options.events.append(makeEvent(input, "model", "agent.model_turn", {
        turn, text: text.join(""), toolCallIds: toolRequests.map((request) => request.callId), completed,
      }));
      if (signal.aborted) return { status: "cancelled", text: text.join("") };
      if (toolRequests.length === 0) return { status: "completed", text: text.join("") };

      const nextInteractions: ToolInteraction[] = [];
      for (const request of toolRequests) {
        const definition = validRequest(request, this.options.tools.definitions());
        if (definition === undefined) {
          await this.options.events.append(makeEvent(input, "model", "agent.tool_request_rejected", { reason: "INVALID_TOOL_REQUEST" }));
          throw new Error("Model returned an invalid tool request.");
        }
        const currentState = await this.options.state.getState(input.sessionId, input.taskId);
        if (currentState !== "active") return { status: currentState, text: text.join("") };
        if (signal.aborted) return { status: "cancelled", text: text.join("") };
        await this.options.events.append(makeEvent(input, "model", "agent.tool_requested", {
          callId: request.callId, name: definition.name, arguments: request.arguments,
        }));
        try {
          const result = await this.options.tools.dispatch(request, signal);
          if (!json(result)) throw new TypeError("Tool result is not JSON.");
          nextInteractions.push({
            request,
            result: { callId: request.callId, name: definition.name, result },
          });
          await this.options.events.append(makeEvent(input, "tool", "agent.tool_result", {
            callId: request.callId, name: definition.name, result,
          }));
        } catch {
          await this.options.events.append(makeEvent(input, "tool", "agent.tool_failed", {
            callId: request.callId, name: definition.name, reason: "TOOL_EXECUTION_FAILED",
          }));
          throw new Error("Tool execution failed.");
        }
      }
      toolHistory = [...toolHistory, ...nextInteractions];
    }
    return { status: "turn_limit", text: text.join("") };
  }
}

export type { ModelPort, ToolDispatcherPort } from "./ports.ts";
