import assert from "node:assert/strict";
import test from "node:test";
import {
  TASK_CONTROL_ACTIONS,
  TASK_CONTROL_STATES,
  canTransitionTask,
  evaluateTaskTransition,
  isTaskControlAction,
  isTaskControlState,
} from "../../../src/runtime/domain/index.ts";
import type { TaskControlAction, TaskControlState } from "../../../src/runtime/domain/index.ts";

test("validates Task control states and actions without coercion", () => {
  for (const state of TASK_CONTROL_STATES) assert.equal(isTaskControlState(state), true);
  for (const action of TASK_CONTROL_ACTIONS) assert.equal(isTaskControlAction(action), true);
  assert.equal(isTaskControlState("running"), false);
  assert.equal(isTaskControlState({ state: "active" }), false);
  assert.equal(isTaskControlAction("workflow.stage.revise"), false);
});

test("follows requirement approval, implementation, and user acceptance gates", () => {
  const path: readonly [TaskControlState, TaskControlAction, TaskControlState][] = [
    ["clarifying", "submit_requirement", "awaiting_requirement_approval"],
    ["awaiting_requirement_approval", "approve_requirement", "active"],
    ["active", "submit_delivery", "awaiting_user_acceptance"],
    ["awaiting_user_acceptance", "accept_delivery", "completed"],
  ];

  for (const [state, action, expected] of path) {
    assert.deepEqual(evaluateTaskTransition(state, action), {
      allowed: true,
      state: expected,
      changed: true,
    });
  }
});

test("supports requirement clarification and delivery rework", () => {
  assert.deepEqual(evaluateTaskTransition("awaiting_requirement_approval", "request_requirement_changes"), {
    allowed: true,
    state: "clarifying",
    changed: true,
  });
  assert.deepEqual(evaluateTaskTransition("awaiting_user_acceptance", "request_rework"), {
    allowed: true,
    state: "active",
    changed: true,
  });
});

test("supports pause, settled pause, and resume", () => {
  assert.deepEqual(evaluateTaskTransition("active", "pause"), {
    allowed: true,
    state: "pausing",
    changed: true,
  });
  assert.deepEqual(evaluateTaskTransition("pausing", "settle_pause"), {
    allowed: true,
    state: "paused",
    changed: true,
  });
  assert.deepEqual(evaluateTaskTransition("paused", "resume"), {
    allowed: true,
    state: "active",
    changed: true,
  });
  assert.equal(canTransitionTask("pausing", "resume"), false);
});

test("allows user-decision resolution to resume work", () => {
  assert.deepEqual(evaluateTaskTransition("active", "request_user_decision"), {
    allowed: true,
    state: "awaiting_user_decision",
    changed: true,
  });
  assert.deepEqual(evaluateTaskTransition("awaiting_user_decision", "resolve_user_decision"), {
    allowed: true,
    state: "active",
    changed: true,
  });
});

test("interrupting a response never changes Task control state", () => {
  for (const state of TASK_CONTROL_STATES) {
    assert.deepEqual(evaluateTaskTransition(state, "interrupt_response"), {
      allowed: true,
      state,
      changed: false,
    });
  }
});

test("completed and ended are terminal and cannot be restarted", () => {
  const restartActions = TASK_CONTROL_ACTIONS.filter((action) => action !== "interrupt_response");
  for (const state of ["completed", "ended"] as const) {
    for (const action of restartActions) {
      assert.equal(canTransitionTask(state, action), false, `${state} must reject ${action}`);
    }
  }
});

test("allows ending a task before implementation begins", () => {
  for (const state of ["clarifying", "awaiting_requirement_approval"] as const) {
    assert.deepEqual(evaluateTaskTransition(state, "end"), {
      allowed: true,
      state: "ended",
      changed: true,
    });
  }
});

test("rejects invalid states, unknown actions, and illegal transitions", () => {
  assert.deepEqual(evaluateTaskTransition("unknown", "pause"), {
    allowed: false,
    reason: "invalid_state",
  });
  assert.deepEqual(evaluateTaskTransition("active", "workflow.stage.revise"), {
    allowed: false,
    reason: "invalid_action",
  });
  assert.deepEqual(evaluateTaskTransition("clarifying", "accept_delivery"), {
    allowed: false,
    reason: "illegal_transition",
  });
});

test("workflow phase changes cannot bypass requirement and delivery gates", () => {
  const workflowChange = { type: "workflow.stage.revise", stage: "implementation" };

  assert.equal(canTransitionTask("awaiting_requirement_approval", workflowChange), false);
  assert.equal(canTransitionTask("active", workflowChange), false);
  assert.equal(canTransitionTask("awaiting_user_acceptance", workflowChange), false);
  assert.equal(canTransitionTask("awaiting_requirement_approval", "approve_requirement"), true);
  assert.equal(canTransitionTask("awaiting_user_acceptance", "accept_delivery"), true);
});
