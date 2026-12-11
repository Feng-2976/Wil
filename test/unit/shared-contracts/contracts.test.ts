import assert from "node:assert/strict";
import test from "node:test";
import {
  PROTOCOL_VERSION,
  createConflictError,
  createErrorResponse,
  createRejectedError,
  validateCommandEnvelope,
  validateEventEnvelope,
  validateResponseEnvelope,
} from "../../../src/shared/contracts/index.ts";
import type {
  CommandEnvelope,
  PayloadValidator,
} from "../../../src/shared/contracts/index.ts";

const acceptPayload: PayloadValidator = () => [];

function command(overrides: Partial<CommandEnvelope> = {}): CommandEnvelope {
  return {
    protocolVersion: PROTOCOL_VERSION,
    kind: "command",
    requestId: "req-001",
    sessionId: "session-001",
    taskId: "task-001",
    expectedRevisions: { sessionRevision: 3, taskRevision: 7, requirementRevision: 2 },
    command: { type: "task.submit-requirement", payload: { summary: "Implement filter" } },
    ...overrides,
  };
}

test("accepts a versioned command with idempotency, task scope, and expected revisions", () => {
  const result = validateCommandEnvelope(command(), acceptPayload);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.requestId, "req-001");
  assert.equal(result.value.sessionId, "session-001");
  assert.equal(result.value.taskId, "task-001");
});

test("requires Task association when Task revisions are supplied", () => {
  const result = validateCommandEnvelope(command({ taskId: undefined }), acceptPayload);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.error.issues?.some((issue) => issue.path === "$.taskId" && issue.code === "required"));
});

test("returns structured validation errors for malformed expectedRevisions without throwing", () => {
  for (const expectedRevisions of [null, [], "invalid"]) {
    assert.doesNotThrow(() => {
      const result = validateCommandEnvelope(command({
        expectedRevisions: expectedRevisions as never,
      }), acceptPayload);

      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.ok(result.error.issues?.some((issue) => issue.path === "$.expectedRevisions"));
      }
    });
  }
});

test("rejects unsupported protocol major versions without echoing the input", () => {
  const secret = "private-api-key-value";
  const result = validateCommandEnvelope(command({
    protocolVersion: { major: 9 } as never,
    command: { type: "task.submit-requirement", payload: { secret } },
  }), acceptPayload);

  assert.equal(result.ok, false);
  assert.equal(JSON.stringify(result).includes(secret), false);
  if (result.ok) return;
  assert.ok(result.error.issues?.some((issue) => issue.code === "unsupported_version"));
});

test("validates command-specific payloads and catches validator exceptions safely", () => {
  const rejected = validateCommandEnvelope(command(), () => [
    { path: "$.payload", code: "payload_rejected" },
  ]);
  const failed = validateCommandEnvelope(command(), () => {
    throw new Error("sensitive implementation details");
  });

  assert.equal(rejected.ok, false);
  if (rejected.ok || failed.ok) return;
  assert.equal(rejected.error.issues?.[0].code, "payload_rejected");
  assert.equal(JSON.stringify(failed).includes("sensitive"), false);
});

test("sanitizes invalid data returned by an untrusted payload validator", () => {
  const secret = "raw-secret-parameter";
  const result = validateCommandEnvelope(command(), () => [
    { path: secret, code: secret as never },
  ]);

  assert.equal(result.ok, false);
  assert.equal(JSON.stringify(result).includes(secret), false);
  if (result.ok) return;
  assert.deepEqual(result.error.issues, [{ path: "$", code: "invalid_value" }]);
});

test("rejects non-JSON payloads and invalid revision numbers", () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const input = command({
    expectedRevisions: { taskRevision: -1 },
    command: { type: "task.update", payload: circular as never },
  });
  const result = validateCommandEnvelope(input, acceptPayload);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.error.issues?.some((issue) => issue.path === "$.expectedRevisions.taskRevision"));
  assert.ok(result.error.issues?.some((issue) => issue.path === "$.command.payload"));
});

test("validates response errors and preserves only safe correlation fields", () => {
  const response = createErrorResponse(command(), createRejectedError("PERMISSION_REQUIRED"));

  assert.deepEqual(validateResponseEnvelope(response), { ok: true, value: response });
  assert.equal(response.requestId, "req-001");
  assert.equal(response.taskId, "task-001");
  assert.equal(JSON.stringify(response).includes("summary"), false);
  if (response.result.ok) throw new Error("Expected an error result");
  assert.equal(response.result.error.code, "REJECTED");
});

test("conflict responses carry revision metadata and no rejected payload", () => {
  const response = createErrorResponse(command(), createConflictError("taskRevision", 7, 8));
  const result = validateResponseEnvelope(response);

  assert.equal(result.ok, true);
  if (response.result.ok) throw new Error("Expected an error result");
  assert.deepEqual(response.result.error, {
    code: "CONFLICT",
    message: "The operation conflicts with the current revision.",
    revisionKind: "taskRevision",
    expectedRevision: 7,
    actualRevision: 8,
  });
});

test("validates sequenced Session events with optional Task association", () => {
  const event = {
    protocolVersion: PROTOCOL_VERSION,
    kind: "event" as const,
    eventId: "event-001",
    sessionId: "session-001",
    sequence: 1,
    occurredAt: "2026-12-11T00:00:00.000Z",
    source: "runtime" as const,
    eventType: "task.created",
    taskId: "task-001",
    payload: { taskId: "task-001" },
  };

  assert.equal(validateEventEnvelope(event, acceptPayload).ok, true);
  assert.equal(validateEventEnvelope({ ...event, source: "model" }, acceptPayload).ok, true);
  assert.equal(validateEventEnvelope({ ...event, source: "workbench" }, acceptPayload).ok, true);
  assert.equal(validateEventEnvelope({ ...event, sequence: 0 }, acceptPayload).ok, false);
  assert.equal(validateEventEnvelope({ ...event, occurredAt: "December 11, 2026" }, acceptPayload).ok, false);
  assert.equal(validateEventEnvelope({ ...event, occurredAt: "2026-02-31T00:00:00.000Z" }, acceptPayload).ok, false);
  assert.equal(validateEventEnvelope({ ...event, taskId: "../../private/path" }, acceptPayload).ok, false);
});
