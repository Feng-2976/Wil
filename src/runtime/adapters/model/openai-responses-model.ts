import OpenAI from "openai";
import type { ResponseInput, ResponseStreamEvent, Tool } from "openai/resources/responses/responses";
import type { ModelPort, ModelRequest, ModelStreamItem, ToolRequest } from "../../agent/ports.ts";

export interface ModelCredentialPort {
  getApiKey(): Promise<string>;
}

export interface OpenAIResponsesModelOptions {
  credentials: ModelCredentialPort;
  baseURL?: string;
}

function safeToolRequest(callId: string, name: string, rawArguments: string): ToolRequest {
  let args: unknown;
  try {
    args = JSON.parse(rawArguments);
  } catch {
    throw new Error("Model returned invalid tool arguments.");
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new Error("Model returned invalid tool arguments.");
  }
  return { callId, name, arguments: args as ToolRequest["arguments"] };
}

function toInput(request: ModelRequest): ResponseInput {
  const sourceText = request.context.sources.map((source) =>
    "[" + source.kind + " sourceId=" + source.sourceId + "]\n" + source.content
  ).join("\n\n");
  const input: ResponseInput = [{
    role: "user",
    content: [{ type: "input_text", text: sourceText }],
  }];
  for (const interaction of request.toolHistory) {
    input.push({
      type: "function_call",
      call_id: interaction.request.callId,
      name: interaction.request.name,
      arguments: JSON.stringify(interaction.request.arguments),
    });
    input.push({
      type: "function_call_output",
      call_id: interaction.result.callId,
      output: JSON.stringify(interaction.result.result),
    });
  }
  return input;
}

function toTools(request: ModelRequest): Array<Tool & { type: "function" }> {
  return request.tools.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters as Record<string, unknown>,
    strict: true,
  }));
}

export class OpenAIResponsesModelAdapter implements ModelPort {
  constructor(private readonly options: OpenAIResponsesModelOptions) {}

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamItem> {
    const apiKey = await this.options.credentials.getApiKey();
    if (!apiKey || !apiKey.trim()) throw new Error("Model credentials are unavailable.");
    const client = new OpenAI({
      apiKey,
      ...(this.options.baseURL === undefined ? {} : { baseURL: this.options.baseURL }),
      maxRetries: 0,
    });
    let stream: AsyncIterable<ResponseStreamEvent>;
    try {
      stream = await client.responses.create({
        model: request.model,
        instructions: request.instructions,
        input: toInput(request),
        tools: toTools(request),
        stream: true,
        store: false,
      }, { signal: request.signal });
    } catch {
      throw new Error(request.signal.aborted ? "Model request cancelled." : "Model request failed.");
    }

    const calls = new Map<string, { callId: string; name: string; arguments: string }>();
    let completed = false;
    try {
      for await (const event of stream) {
        const item = this.mapEvent(event, calls);
        if (item !== undefined) {
          yield item;
          if (item.type === "completed") completed = true;
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message === "Model returned invalid tool arguments.") throw error;
      throw new Error(request.signal.aborted ? "Model request cancelled." : "Model request failed.");
    }
    if (!completed && !request.signal.aborted) throw new Error("Model stream ended before completion.");
  }

  private mapEvent(
    event: ResponseStreamEvent,
    calls: Map<string, { callId: string; name: string; arguments: string }>,
  ): ModelStreamItem | undefined {
    if (event.type === "response.output_text.delta") return { type: "text_delta", text: event.delta };
    if (event.type === "response.output_item.added" && event.item.type === "function_call") {
      calls.set(event.item.call_id, {
        callId: event.item.call_id,
        name: event.item.name,
        arguments: event.item.arguments,
      });
    }
    if (event.type === "response.function_call_arguments.delta") {
      const call = calls.get(event.item_id);
      if (call !== undefined) call.arguments += event.delta;
    }
    if (event.type === "response.function_call_arguments.done") {
      const call = calls.get(event.item_id);
      if (call !== undefined) call.arguments = event.arguments;
    }
    if (event.type === "response.output_item.done" && event.item.type === "function_call") {
      const call = calls.get(event.item.call_id);
      const request = safeToolRequest(
        event.item.call_id,
        event.item.name,
        event.item.arguments || call?.arguments || "",
      );
      return { type: "tool_request", request };
    }
    if (event.type === "response.completed") return { type: "completed" };
    if (event.type === "response.failed" || event.type === "error") {
      throw new Error("Model request failed.");
    }
    return undefined;
  }
}
