import assert from "node:assert/strict";
import test from "node:test";
import { SqliteEventStore } from "../../../src/runtime/infrastructure/sqlite/index.ts";
import { VerificationEvidenceService } from "../../../src/runtime/verification/index.ts";

const BASE_INPUT = {
  sessionId: "session-1",
  taskId: "task-1",
  requirementRevisionId: "req-r1",
  workspaceRevision: "work-r1",
  runId: "run-1",
  commandOrMethod: "npm test -- --test-name-pattern evidence",
  expectedResult: "Evidence cases pass",
  actualResult: "Evidence cases pass",
  coverageBoundary: "Unit evidence model only",
  executionState: "executed",
  status: "passed",
} as const;

function setup() {
  const store = SqliteEventStore.open();
  store.createSession({ scope: "session", requestId: "create-session", sessionId: "session-1" });
  store.createTask({
    scope: "task",
    requestId: "create-task",
    sessionId: "session-1",
    taskId: "task-1",
  });
  const service = new VerificationEvidenceService(store, {
    now: () => "2026-12-11T01:02:03.000Z",
    createEvidenceId: () => "evidence-1",
  });
  return { store, service };
}

test("creates and lists persistent evidence with explicit current revisions", () => {
  const { store, service } = setup();
  try {
    const created = service.create(BASE_INPUT);
    assert.deepEqual(created, {
      ...BASE_INPUT,
      evidenceId: "evidence-1",
      createdAt: "2026-12-11T01:02:03.000Z",
    });

    assert.deepEqual(service.list({
      sessionId: "session-1",
      taskId: "task-1",
      currentRequirementRevisionId: "req-r1",
      currentWorkspaceRevision: "work-r1",
    }), [{ ...created, freshness: "current", staleReasons: [] }]);
    assert.deepEqual(store.listVerificationEvidence("session-1", "task-1"), [created]);
  } finally {
    store.close();
  }
});

test("marks evidence stale when either requirement or workspace revision changes", () => {
  const { store, service } = setup();
  try {
    service.create(BASE_INPUT);
    const [stale] = service.list({
      sessionId: "session-1",
      taskId: "task-1",
      currentRequirementRevisionId: "req-r2",
      currentWorkspaceRevision: "work-r2",
    });
    assert.equal(stale?.freshness, "stale");
    assert.deepEqual(stale?.staleReasons, [
      "requirement_revision_changed",
      "workspace_revision_changed",
    ]);
  } finally {
    store.close();
  }
});

test("requires executed verification before evidence can pass", () => {
  const { store, service } = setup();
  try {
    assert.throws(() => service.create({
      ...BASE_INPUT,
      executionState: "not_run",
      status: "passed",
    }), /cannot pass unless verification was executed/);
    assert.deepEqual(store.listVerificationEvidence("session-1", "task-1"), []);
  } finally {
    store.close();
  }
});

test("enforces status and execution state combinations and rejects unknown fields", () => {
  const { store, service } = setup();
  try {
    assert.throws(() => service.create({ ...BASE_INPUT, status: "not_run" }), /executionState not_run/);
    assert.throws(() => service.create({ ...BASE_INPUT, extra: "not in schema" }), /Unknown field/);
    assert.throws(() => service.create({
      ...BASE_INPUT,
      runId: undefined,
      operationId: undefined,
    }), /must reference a Run or Operation/);

    const notRun = service.create({
      ...BASE_INPUT,
      runId: undefined,
      operationId: "operation-1",
      executionState: "not_run",
      status: "not_run",
    });
    assert.equal(notRun.status, "not_run");
  } finally {
    store.close();
  }
});
