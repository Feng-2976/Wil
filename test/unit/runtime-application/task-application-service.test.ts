import assert from "node:assert/strict";
import test from "node:test";
import { PROTOCOL_VERSION } from "../../../src/shared/contracts/index.ts";
import type { CommandEnvelope, ResponseEnvelope } from "../../../src/shared/contracts/index.ts";
import { SqliteEventStore } from "../../../src/runtime/infrastructure/sqlite/index.ts";
import { TaskApplicationService } from "../../../src/runtime/application/task-application-service.ts";

const USER_CONFIRMATION = { kind: "user", actorId: "user-1", confirmationSource: "user-confirmed" } as const;

function createCommand(
  requestId: string,
  sessionRevision: number,
  taskRevision: number | undefined,
  type: string,
  payload: CommandEnvelope["command"]["payload"],
  taskId?: string,
): CommandEnvelope {
  return {
    protocolVersion: PROTOCOL_VERSION,
    kind: "command",
    requestId,
    sessionId: "session-1",
    ...(taskId === undefined ? {} : { taskId }),
    expectedRevisions: {
      sessionRevision,
      ...(taskRevision === undefined ? {} : { taskRevision }),
    },
    command: { type, payload },
  };
}

function resultOf(response: ResponseEnvelope): Record<string, unknown> {
  assert.equal(response.result.ok, true);
  if (!response.result.ok || typeof response.result.value !== "object" || response.result.value === null) {
    throw new Error("Expected a successful object result.");
  }
  return response.result.value as Record<string, unknown>;
}

function setup() {
  const store = SqliteEventStore.open();
  store.createSession({ scope: "session.create", requestId: "session-create", sessionId: "session-1" });
  const service = new TaskApplicationService(store, { now: () => "2026-12-11T00:00:00.000Z" });
  return { store, service };
}

test("runs the minimal Task lifecycle with confirmation gates and stable revisions", () => {
  const { store, service } = setup();
  try {
    const created = service.execute(createCommand("create", 0, undefined, "task.create", { taskId: "task-1" }), USER_CONFIRMATION);
    assert.equal(resultOf(created).controlState, "clarifying");
    assert.equal(resultOf(created).revision, 0);

    const submitted = service.execute(createCommand(
      "requirement-submit", 1, 0, "requirement.submit", { summary: "Add a task list" }, "task-1",
    ));
    assert.equal(resultOf(submitted).controlState, "awaiting_requirement_approval");
    assert.equal(resultOf(submitted).revision, 1);

    const deniedApproval = service.execute(createCommand(
      "requirement-approve-denied", 2, 1, "requirement.approve", {}, "task-1",
    ));
    assert.equal(deniedApproval.result.ok, false);
    if (!deniedApproval.result.ok) assert.equal(deniedApproval.result.error.reasonCode, "USER_CONFIRMATION_REQUIRED");

    const approved = service.execute(createCommand(
      "requirement-approve", 2, 1, "requirement.approve", {}, "task-1",
    ), { kind: "user", actorId: "user-1", confirmationSource: "user-confirmed" });
    assert.equal(resultOf(approved).controlState, "active");
    assert.equal(resultOf(approved).revision, 2);

    const delivered = service.execute(createCommand(
      "delivery-submit", 3, 2, "delivery.submit", { summary: "Implementation is ready" }, "task-1",
    ));
    assert.equal(resultOf(delivered).controlState, "awaiting_user_acceptance");
    assert.equal(resultOf(delivered).revision, 3);

    const accepted = service.execute(createCommand(
      "delivery-accept", 4, 3, "delivery.accept", {}, "task-1",
    ), { kind: "user", actorId: "user-1", confirmationSource: "acceptance" });
    assert.equal(resultOf(accepted).controlState, "completed");
    assert.equal(resultOf(accepted).revision, 4);

    const nextEvent = store.appendContextEvent({
      scope: "test:event",
      requestId: "after-lifecycle",
      sessionId: "session-1",
      source: "system",
      eventType: "test.marker",
      payload: {},
    });
    assert.equal(nextEvent.sequence, 6);
  } finally {
    store.close();
  }
});

test("replays the original response without applying a command twice", () => {
  const { store, service } = setup();
  try {
    const command = createCommand("create-retry", 0, undefined, "task.create", { taskId: "task-1" });
    const first = service.execute(command, USER_CONFIRMATION);
    const replay = service.execute(command, USER_CONFIRMATION);
    assert.deepEqual(replay, first);

    const nextEvent = store.appendContextEvent({
      scope: "test:event",
      requestId: "after-replay",
      sessionId: "session-1",
      source: "system",
      eventType: "test.marker",
      payload: {},
    });
    assert.equal(nextEvent.sequence, 2);
  } finally {
    store.close();
  }
});

test("rejects stale revisions and illegal delivery acceptance without recording events", () => {
  const { store, service } = setup();
  try {
    const created = service.execute(createCommand("create", 0, undefined, "task.create", { taskId: "task-1" }), USER_CONFIRMATION);
    assert.equal(created.result.ok, true);
    const stale = service.execute(createCommand(
      "stale", 0, 0, "requirement.submit", { summary: "A requirement" }, "task-1",
    ));
    assert.equal(stale.result.ok, false);
    if (!stale.result.ok) {
      assert.equal(stale.result.error.code, "CONFLICT");
      assert.equal(stale.result.error.revisionKind, "sessionRevision");
    }

    const illegal = service.execute(createCommand(
      "illegal", 1, 0, "delivery.accept", {}, "task-1",
    ), { kind: "user", actorId: "user-1", confirmationSource: "confirmed" });
    assert.equal(illegal.result.ok, false);
    if (!illegal.result.ok) assert.equal(illegal.result.error.reasonCode, "ILLEGAL_TASK_TRANSITION");

    const nextEvent = store.appendContextEvent({
      scope: "test:event",
      requestId: "after-rejections",
      sessionId: "session-1",
      source: "system",
      eventType: "test.marker",
      payload: {},
    });
    assert.equal(nextEvent.sequence, 2);
  } finally {
    store.close();
  }
});

test("settles a pause synchronously when no executor lifecycle is attached", () => {
  const { store, service } = setup();
  try {
    service.execute(createCommand("create", 0, undefined, "task.create", { taskId: "task-1" }), USER_CONFIRMATION);
    const requirement = service.execute(createCommand(
      "requirement-submit", 1, 0, "requirement.submit", { summary: "A requirement" }, "task-1",
    ));
    assert.equal(resultOf(requirement).controlState, "awaiting_requirement_approval");
    service.execute(createCommand(
      "requirement-approve", 2, 1, "requirement.approve", {}, "task-1",
    ), { kind: "user", actorId: "user-1", confirmationSource: "confirmed" });
    const paused = service.execute(createCommand("pause", 3, 2, "task.pause", {}, "task-1"));
    assert.equal(resultOf(paused).controlState, "paused");
    assert.equal(resultOf(paused).revision, 3);
    const followingEvent = store.appendContextEvent({
      scope: "test:event",
      requestId: "after-pause",
      sessionId: "session-1",
      source: "system",
      eventType: "test.marker",
      payload: {},
    });
    assert.equal(followingEvent.sequence, 5);
  } finally {
    store.close();
  }
});

test("does not expose submitted payload in structured validation errors", () => {
  const { store, service } = setup();
  try {
    const invalid = service.execute(createCommand(
      "invalid", 0, undefined, "task.create", { taskId: "private marker" },
    ), USER_CONFIRMATION);
    assert.equal(invalid.result.ok, false);
    assert.equal(JSON.stringify(invalid).includes("private marker"), false);
  } finally {
    store.close();
  }
});

test("requires a user confirmation source before creating a delegated Task", () => {
  const { store, service } = setup();
  try {
    const command = createCommand("create-confirmation", 0, undefined, "task.create", { taskId: "task-1" });
    const deniedActors = [
      undefined,
      { kind: "agent", actorId: "agent-1" } as const,
      { kind: "user", actorId: "user-1" } as const,
    ];
    for (const actor of deniedActors) {
      const denied = service.execute(command, actor);
      assert.equal(denied.result.ok, false);
      if (!denied.result.ok) assert.equal(denied.result.error.reasonCode, "USER_CONFIRMATION_REQUIRED");
    }

    const created = service.execute(command, USER_CONFIRMATION);
    assert.equal(created.result.ok, true);
    assert.equal(resultOf(created).taskId, "task-1");
  } finally {
    store.close();
  }
});

test("maps risk request and resolution through user-decision domain states", () => {
  const { store, service } = setup();
  try {
    service.execute(createCommand("create", 0, undefined, "task.create", { taskId: "task-1" }), USER_CONFIRMATION);
    service.execute(createCommand(
      "requirement-submit", 1, 0, "requirement.submit", { summary: "A requirement" }, "task-1",
    ));
    service.execute(createCommand(
      "requirement-approve", 2, 1, "requirement.approve", {}, "task-1",
    ), USER_CONFIRMATION);

    const riskRequested = service.execute(createCommand(
      "risk-request", 3, 2, "risk.request", { riskId: "risk-1", description: "Need a decision" }, "task-1",
    ));
    assert.equal(resultOf(riskRequested).controlState, "awaiting_user_decision");
    assert.equal(resultOf(riskRequested).revision, 3);
    assert.deepEqual(service.execute(createCommand(
      "risk-request", 3, 2, "risk.request", { riskId: "risk-1", description: "Need a decision" }, "task-1",
    )), riskRequested);

    const secondRisk = service.execute(createCommand(
      "risk-request-second", 4, 3, "risk.request", { riskId: "risk-2", description: "Another decision" }, "task-1",
    ));
    assert.equal(secondRisk.result.ok, false);
    if (!secondRisk.result.ok) assert.equal(secondRisk.result.error.reasonCode, "RISK_DECISION_ALREADY_PENDING");

    const wrongRiskId = service.execute(createCommand(
      "risk-resolve-wrong-id", 4, 3, "risk.resolve", { riskId: "risk-2", resolution: "Proceed" }, "task-1",
    ), USER_CONFIRMATION);
    assert.equal(wrongRiskId.result.ok, false);
    if (!wrongRiskId.result.ok) assert.equal(wrongRiskId.result.error.reasonCode, "RISK_DECISION_NOT_PENDING");
    assert.equal(JSON.stringify(wrongRiskId).includes("Need a decision"), false);

    const deniedResolution = service.execute(createCommand(
      "risk-resolve-denied", 4, 3, "risk.resolve", { riskId: "risk-1", resolution: "Proceed" }, "task-1",
    ));
    assert.equal(deniedResolution.result.ok, false);
    if (!deniedResolution.result.ok) {
      assert.equal(deniedResolution.result.error.reasonCode, "USER_CONFIRMATION_REQUIRED");
    }

    const riskResolved = service.execute(createCommand(
      "risk-resolve", 4, 3, "risk.resolve", { riskId: "risk-1", resolution: "Proceed" }, "task-1",
    ), USER_CONFIRMATION);
    assert.equal(resultOf(riskResolved).controlState, "active");
    assert.equal(resultOf(riskResolved).revision, 4);
  } finally {
    store.close();
  }
});
