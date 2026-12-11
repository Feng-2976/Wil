export const TASK_CONTROL_STATES = [
  "clarifying",
  "awaiting_requirement_approval",
  "active",
  "pausing",
  "paused",
  "awaiting_user_decision",
  "awaiting_user_acceptance",
  "completed",
  "ended",
] as const;

export type TaskControlState = (typeof TASK_CONTROL_STATES)[number];

export const TASK_CONTROL_ACTIONS = [
  "submit_requirement",
  "request_requirement_changes",
  "approve_requirement",
  "pause",
  "settle_pause",
  "resume",
  "request_user_decision",
  "resolve_user_decision",
  "submit_delivery",
  "request_rework",
  "accept_delivery",
  "end",
  "interrupt_response",
] as const;

export type TaskControlAction = (typeof TASK_CONTROL_ACTIONS)[number];

export type TaskTransitionResult =
  | { allowed: true; state: TaskControlState; changed: boolean }
  | { allowed: false; reason: "invalid_state" | "invalid_action" | "illegal_transition" };

const STATE_SET: ReadonlySet<string> = new Set(TASK_CONTROL_STATES);
const ACTION_SET: ReadonlySet<string> = new Set(TASK_CONTROL_ACTIONS);

const TRANSITIONS: Readonly<
  Record<TaskControlState, Partial<Record<TaskControlAction, TaskControlState>>>
> = {
  clarifying: {
    submit_requirement: "awaiting_requirement_approval",
    end: "ended",
  },
  awaiting_requirement_approval: {
    request_requirement_changes: "clarifying",
    approve_requirement: "active",
    end: "ended",
  },
  active: {
    pause: "pausing",
    request_user_decision: "awaiting_user_decision",
    submit_delivery: "awaiting_user_acceptance",
    end: "ended",
  },
  pausing: {
    settle_pause: "paused",
    end: "ended",
  },
  paused: {
    resume: "active",
    end: "ended",
  },
  awaiting_user_decision: {
    resolve_user_decision: "active",
    end: "ended",
  },
  awaiting_user_acceptance: {
    request_rework: "active",
    accept_delivery: "completed",
    end: "ended",
  },
  completed: {},
  ended: {},
};

export function isTaskControlState(value: unknown): value is TaskControlState {
  return typeof value === "string" && STATE_SET.has(value);
}

export function isTaskControlAction(value: unknown): value is TaskControlAction {
  return typeof value === "string" && ACTION_SET.has(value);
}

export function evaluateTaskTransition(
  currentState: unknown,
  action: unknown,
): TaskTransitionResult {
  if (!isTaskControlState(currentState)) {
    return { allowed: false, reason: "invalid_state" };
  }
  if (!isTaskControlAction(action)) {
    return { allowed: false, reason: "invalid_action" };
  }
  if (action === "interrupt_response") {
    return { allowed: true, state: currentState, changed: false };
  }

  const nextState = TRANSITIONS[currentState][action];
  if (nextState === undefined) {
    return { allowed: false, reason: "illegal_transition" };
  }
  return { allowed: true, state: nextState, changed: nextState !== currentState };
}

export function canTransitionTask(
  currentState: unknown,
  action: unknown,
): boolean {
  return evaluateTaskTransition(currentState, action).allowed;
}
