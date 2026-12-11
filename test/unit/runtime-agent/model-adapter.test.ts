import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { OpenAIResponsesModelAdapter } from "../../../src/runtime/adapters/model/openai-responses-model.ts";

function sseEvent(type: string, value: Record<string, unknown>): string {
  return "event: " + type + "\ndata: " + JSON.stringify({ type, ...value }) + "\n\n";
}

async function withServer(
  handler: (requestBody: Record<string, unknown>, authorization: string | undefined) => string,
  run: (baseURL: string) => Promise<void>,
): Promise<void> {
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => { body += chunk; });
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      response.end(handler(JSON.parse(body) as Record<string, unknown>, request.headers.authorization));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Mock server did not bind.");
  try {
    await run("http://127.0.0.1:" + address.port + "/v1");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

const request = {
  model: "mock-model",
  instructions: "Use tools when needed.",
  context: {
    sessionId: "session-1",
    sources: [{ kind: "user_message" as const, sourceId: "msg-1", content: "Inspect the file." }],
  },
  tools: [{
    name: "read_file",
    description: "Read a file.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
  }],
  toolHistory: [],
  signal: new AbortController().signal,
};

test("OpenAI Responses adapter streams text and completed function calls through local mock HTTP", async () => {
  await withServer((body, authorization) => {
    assert.equal(authorization, "Bearer local-test-credential");
    assert.equal(body.model, "mock-model");
    assert.equal(body.store, false);
    assert.equal(Array.isArray(body.tools), true);
    const fn = (id: string, callId: string, args: string) => ({
      id, call_id: callId, name: "read_file", arguments: args, type: "function_call", status: "completed",
    });
    return [
      sseEvent("response.output_text.delta", { delta: "Looking." }),
      sseEvent("response.output_item.added", { output_index: 0, item: fn("item-1", "call-1", "") }),
      sseEvent("response.function_call_arguments.delta", { item_id: "item-1", output_index: 0, delta: "{\"path\":\"src/a.ts\"}" }),
      sseEvent("response.function_call_arguments.done", { item_id: "item-1", output_index: 0, arguments: "{\"path\":\"src/a.ts\"}" }),
      sseEvent("response.output_item.done", { output_index: 0, item: fn("item-1", "call-1", "{\"path\":\"src/a.ts\"}") }),
      sseEvent("response.completed", { response: { id: "resp-1", status: "completed", output: [] } }),
    ].join("");
  }, async (baseURL) => {
    const adapter = new OpenAIResponsesModelAdapter({
      credentials: { async getApiKey() { return "local-test-credential"; } },
      baseURL,
    });
    const items = [];
    for await (const item of adapter.stream(request)) items.push(item);
    assert.deepEqual(items, [
      { type: "text_delta", text: "Looking." },
      { type: "tool_request", request: { callId: "call-1", name: "read_file", arguments: { path: "src/a.ts" } } },
      { type: "completed" },
    ]);
  });
});

test("OpenAI Responses adapter converts malformed tool arguments to a sanitized error", async () => {
  await withServer(() => [
    sseEvent("response.output_item.done", {
      output_index: 0,
      item: { id: "item-2", call_id: "call-2", name: "read_file", arguments: "not-json", type: "function_call", status: "completed" },
    }),
  ].join(""), async (baseURL) => {
    const adapter = new OpenAIResponsesModelAdapter({
      credentials: { async getApiKey() { return "local-test-credential"; } },
      baseURL,
    });
    await assert.rejects(async () => {
      for await (const _item of adapter.stream(request)) { /* consume stream */ }
    }, /invalid tool arguments/i);
  });
});
