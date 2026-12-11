import assert from "node:assert/strict";
import test from "node:test";
import { AgentLoop } from "../../../src/runtime/agent/agent-loop.ts";
import type { AgentEvent, AgentLoopOptions, ModelRequest, ModelStreamItem, ToolDefinition } from "../../../src/runtime/agent/ports.ts";

const definition: ToolDefinition = {
  name: "read_file",
  description: "Read a repository file.",
  parameters: {
    type: "object",
    properties: { path: { type: "string", minLength: 1 } },
    required: ["path"],
    additionalProperties: false,
  },
};

function setup(
  responses: ModelStreamItem[][],
  getState: AgentLoopOptions["state"]["getState"] = async () => "active",
) {
  const events: AgentEvent[] = [];
  const requests: ModelRequest[] = [];
  const dispatched: string[] = [];
  let responseIndex = 0;
  const loop = new AgentLoop({
    modelName: "mock-model",
    instructions: "Follow the user request.",
    model: {
      async *stream(request) {
        requests.push(request);
        for (const item of responses[responseIndex++] ?? []) yield item;
      },
    },
    tools: {
      definitions: () => [definition],
      async dispatch(request) {
        dispatched.push(request.name);
        return { content: "file contents" };
      },
    },
    events: { async append(event) { events.push(event); } },
    state: { getState },
  });
  return { loop, events, requests, dispatched };
}

test("AgentLoop assembles attributed context, dispatches validated tools, and persists turn events", async () => {
  const { loop, events, requests, dispatched } = setup([
    [{ type: "tool_request", request: { callId: "call-1", name: "read_file", arguments: { path: "src/a.ts" } } }],
    [{ type: "text_delta", text: "Done." }, { type: "completed" }],
  ]);
  const result = await loop.run({
    sessionId: "session-1", taskId: "task-1", runId: "run-1", userMessage: "Read this file",
    context: [{ kind: "context_event", sourceId: "event-7", content: "Prior note" }],
  });
  assert.deepEqual(result, { status: "completed", text: "Done." });
  assert.deepEqual(dispatched, ["read_file"]);
  assert.equal(requests[0]?.context.sources[0]?.sourceId, "event-7");
  assert.equal(requests[0]?.context.sources[1]?.sourceId, "message:run-1");
  assert.equal(requests[1]?.toolHistory[0]?.result.callId, "call-1");
  assert.ok(events.some((event) => event.eventType === "agent.user_message"));
  assert.ok(events.some((event) => event.eventType === "agent.tool_result"));
  assert.ok(events.some((event) => event.eventType === "agent.model_turn"));
});

test("AgentLoop rejects unknown tools and arguments outside the declared schema", async () => {
  const { loop, dispatched } = setup([[
    { type: "tool_request", request: { callId: "call-2", name: "read_file", arguments: { path: "", extra: true } } },
  ]]);
  await assert.rejects(loop.run({
    sessionId: "session-1", runId: "run-1", userMessage: "Run it", context: [],
  }), /invalid tool request/i);
  assert.deepEqual(dispatched, []);
});

test("AgentLoop does not dispatch a tool after pause and honors AbortSignal", async () => {
  const paused = setup([[
    { type: "tool_request", request: { callId: "call-3", name: "read_file", arguments: { path: "src/a.ts" } } },
  ]], async () => "paused");
  const result = await paused.loop.run({
    sessionId: "session-1", runId: "run-1", userMessage: "Run it", context: [],
  });
  assert.deepEqual(result, { status: "paused", text: "" });
  assert.deepEqual(paused.dispatched, []);

  const controller = new AbortController();
  controller.abort();
  const cancelled = setup([]);
  assert.deepEqual(await cancelled.loop.run({
    sessionId: "session-1", runId: "run-2", userMessage: "Stop", context: [], signal: controller.signal,
  }), { status: "cancelled", text: "" });
});
