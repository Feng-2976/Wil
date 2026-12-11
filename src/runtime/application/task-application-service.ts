import {
  PROTOCOL_VERSION,
  createConflictError,
  createErrorResponse,
  createInternalError,
  createRejectedError,
  validateCommandEnvelope,
} from "../../shared/contracts/index.ts";
import type {
  CommandEnvelope,
  ContractError,
  JsonValue,
  PayloadValidator,
  ResponseEnvelope,
} from "../../shared/contracts/index.ts";
import { evaluateTaskTransition } from "../domain/index.ts";
import type { TaskControlAction } from "../domain/index.ts";
import { IdempotencyConflictError, SqliteEventStore } from "../infrastructure/sqlite/index.ts";
import type { TaskCommandDecision } from "../infrastructure/sqlite/index.ts";

export interface TaskActor {
  kind: "user" | "agent";
  actorId: string;
  confirmationSource?: string;
}

export interface TaskAuthorizationPort {
  authorize(commandType: string, actor: TaskActor | undefined): boolean;
}

export interface TaskApplicationServiceOptions {
  authorization?: TaskAuthorizationPort;
  now?: () => string;
}

const USER_CONFIRMATION_COMMANDS = new Set([
  "task.create",
  "requirement.approve",
  "delivery.accept",
  "task.rework",
  "task.end",
  "risk.resolve",
]);

const COMMAND_ACTIONS: Readonly<Record<string, TaskControlAction>> = {
  "requirement.submit": "submit_requirement",
  "requirement.approve": "approve_requirement",
  "task.pause": "pause",
  "task.interrupt": "interrupt_response",
  "task.end": "end",
  "delivery.submit": "submit_delivery",
  "delivery.accept": "accept_delivery",
  "task.rework": "request_rework",
  "risk.request": "request_user_decision",
  "risk.resolve": "resolve_user_decision",
};

const COMMAND_EVENT_TYPES: Readonly<Record<string, string>> = {
  "task.create": "task.created",
  "requirement.submit": "requirement.submitted",
  "requirement.approve": "requirement.approved",
  // The event records the request while this Executor-free slice settles before responding.
  "task.pause": "task.pause_requested",
  "task.interrupt": "task.response_interrupted",
  "task.end": "task.ended",
  "delivery.submit": "delivery.submitted",
  "delivery.accept": "delivery.accepted",
  "task.rework": "task.rework_requested",
  "risk.request": "risk.requested",
  "risk.resolve": "risk.resolved",
};

const COMMAND_TYPES = new Set(Object.keys(COMMAND_EVENT_TYPES));
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function isRecord(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: JsonValue | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validatePayload(type: string, payload: JsonValue) {
  const issues: { path: string; code: "invalid_type" | "invalid_format" | "required" | "invalid_value" }[] = [];
  if (!COMMAND_TYPES.has(type)) return [{ path: "$.type", code: "invalid_value" as const }];
  if (!isRecord(payload)) return [{ path: "$", code: "invalid_type" as const }];

  const requiredStrings: Readonly<Record<string, readonly string[]>> = {
    "task.create": ["taskId"],
    "requirement.submit": ["summary"],
    "delivery.submit": ["summary"],
    "task.rework": ["feedback"],
    "risk.request": ["riskId", "description"],
    "risk.resolve": ["riskId", "resolution"],
  };
  for (const field of requiredStrings[type] ?? []) {
    if (!(field in payload)) issues.push({ path: `$.${field}`, code: "required" });
    else if (!isNonEmptyString(payload[field])) issues.push({ path: `$.${field}`, code: "invalid_value" });
  }
  if (type === "task.create" && isNonEmptyString(payload.taskId) && !IDENTIFIER_PATTERN.test(payload.taskId)) {
    issues.push({ path: "$.taskId", code: "invalid_format" });
  }
  for (const field of ["requirement.approve", "task.pause", "task.interrupt", "task.end", "delivery.accept"] as const) {
    if (type === field && Object.keys(payload).length !== 0) {
      issues.push({ path: "$", code: "invalid_value" });
    }
  }
  return issues;
}

function toJsonValue(value: ResponseEnvelope): JsonValue {
  return value as unknown as JsonValue;
}

function response(
  command: Pick<CommandEnvelope, "requestId" | "sessionId" | "taskId">,
  result: ResponseEnvelope["result"],
): ResponseEnvelope {
  return {
    protocolVersion: PROTOCOL_VERSION,
    kind: "response",
    requestId: command.requestId,
    sessionId: command.sessionId,
    ...(command.taskId === undefined ? {} : { taskId: command.taskId }),
    result,
  };
}

function errorResult(error: ContractError): ResponseEnvelope["result"] {
  return createErrorResponse({ requestId: "placeholder", sessionId: "placeholder" }, error).result;
}

function defaultAuthorization(commandType: string, actor: TaskActor | undefined): boolean {
  if (!USER_CONFIRMATION_COMMANDS.has(commandType)) return true;
  return actor?.kind === "user"
    && typeof actor.confirmationSource === "string"
    && actor.confirmationSource.trim().length > 0;
}

export class TaskApplicationService {
  private readonly authorization: TaskAuthorizationPort;
  private readonly now: () => string;

  constructor(
    private readonly store: SqliteEventStore,
    options: TaskApplicationServiceOptions = {},
  ) {
    this.authorization = options.authorization ?? { authorize: defaultAuthorization };
    this.now = options.now ?? (() => new Date().toISOString());
  }

  execute(input: unknown, actor?: TaskActor): ResponseEnvelope {
    const checked = validateCommandEnvelope(input, validatePayload as PayloadValidator);
    if (!checked.ok) {
      const fallback = isRecord(input as JsonValue) ? input as Record<string, JsonValue> : {};
      const errorResponse = createErrorResponse({
        requestId: typeof fallback.requestId === "string" ? fallback.requestId : "invalid-request",
        sessionId: typeof fallback.sessionId === "string" ? fallback.sessionId : "invalid-session",
        ...(typeof fallback.taskId === "string" ? { taskId: fallback.taskId } : {}),
      }, checked.error);
      return errorResponse;
    }

    const command = checked.value;
    const commandType = command.command.type;
    if (!this.authorization.authorize(commandType, actor)) {
      return createErrorResponse(command, createRejectedError("USER_CONFIRMATION_REQUIRED"));
    }

    const payload = command.command.payload as { [key: string]: JsonValue };
    const taskId = commandType === "task.create"
      ? String(payload.taskId)
      : command.taskId;
    const expected = command.expectedRevisions;
    const hasExpectedRevisions = expected?.sessionRevision !== undefined
      && (commandType === "task.create" || expected.taskRevision !== undefined);
    if (taskId === undefined || !hasExpectedRevisions) {
      return createErrorResponse(command, createRejectedError("EXPECTED_REVISIONS_REQUIRED"));
    }

    const eventPayload = this.eventPayload(commandType, payload);
    try {
      const result = this.store.executeTaskCommand({
        scope: `task.application:${command.sessionId}`,
        requestId: command.requestId,
        request: command as unknown as JsonValue,
        sessionId: command.sessionId,
        taskId,
        decide: ({ session, task, pendingRisk }) => {
          const currentResponse = (resultValue: ResponseEnvelope["result"]): JsonValue =>
            toJsonValue(response(command, resultValue));

          if (session === undefined) {
            return { response: currentResponse(errorResult(createRejectedError("SESSION_NOT_FOUND"))) };
          }
          if (session.lastEventSequence !== expected.sessionRevision) {
            return {
              response: currentResponse(errorResult(createConflictError(
                "sessionRevision",
                expected.sessionRevision!,
                session.lastEventSequence,
              ))),
            };
          }

          if (commandType === "task.create") {
            if (task !== undefined) {
              return { response: currentResponse(errorResult(createRejectedError("TASK_ALREADY_EXISTS"))) };
            }
            const createdAt = this.now();
            const createdTask = {
              taskId,
              sessionId: command.sessionId,
              controlState: "clarifying" as const,
              createdAt,
            };
            const successResponse = response(command, {
              ok: true,
              value: { taskId, controlState: createdTask.controlState, revision: 0 },
            });
            return {
              response: toJsonValue(successResponse),
              createTask: createdTask,
              event: {
                source: actor?.kind ?? "agent",
                eventType: COMMAND_EVENT_TYPES[commandType]!,
                payload: { taskId },
              },
            };
          }

          if (task === undefined) {
            return { response: currentResponse(errorResult(createRejectedError("TASK_NOT_FOUND"))) };
          }
          if (task.revision !== expected.taskRevision) {
            return {
              response: currentResponse(errorResult(createConflictError(
                "taskRevision",
                expected.taskRevision!,
                task.revision,
              ))),
            };
          }

          if (commandType === "risk.request" && pendingRisk !== undefined) {
            return {
              response: currentResponse(errorResult(createRejectedError("RISK_DECISION_ALREADY_PENDING"))),
            };
          }
          if (commandType === "risk.resolve"
            && (task.controlState !== "awaiting_user_decision"
              || pendingRisk === undefined
              || pendingRisk.riskId !== payload.riskId)) {
            return {
              response: currentResponse(errorResult(createRejectedError("RISK_DECISION_NOT_PENDING"))),
            };
          }

          const action = COMMAND_ACTIONS[commandType];
          let nextControlState = task.controlState;
          let stateChanged = false;
          if (action !== undefined) {
            const transition = evaluateTaskTransition(task.controlState, action);
            if (!transition.allowed) {
              return { response: currentResponse(errorResult(createRejectedError("ILLEGAL_TASK_TRANSITION"))) };
            }
            nextControlState = transition.state;
            stateChanged = transition.changed;
            if (commandType === "task.pause" && nextControlState === "pausing") {
              // Without an Executor, settle immediately and keep one revision per command.
              const settled = evaluateTaskTransition(nextControlState, "settle_pause");
              if (!settled.allowed) {
                return { response: currentResponse(errorResult(createRejectedError("ILLEGAL_TASK_TRANSITION"))) };
              }
              nextControlState = settled.state;
            }
          }

          const value: JsonValue = {
            taskId: task.taskId,
            controlState: nextControlState,
            revision: task.revision + (stateChanged ? 1 : 0),
          };
          const successResponse = response(command, { ok: true, value });
          const decision: TaskCommandDecision = {
            response: toJsonValue(successResponse),
            ...(stateChanged ? { nextControlState } : {}),
            ...(commandType === "risk.request" ? {
              createPendingRisk: {
                riskId: String(payload.riskId),
                description: String(payload.description),
                requestedAt: this.now(),
              },
            } : {}),
            ...(commandType === "risk.resolve" ? { resolvePendingRiskId: String(payload.riskId) } : {}),
            ...(commandType === "task.end" && pendingRisk !== undefined
              ? { removePendingRiskId: pendingRisk.riskId }
              : {}),
            event: {
              source: actor?.kind ?? "agent",
              eventType: COMMAND_EVENT_TYPES[commandType]!,
              payload: eventPayload,
            },
          };
          return decision;
        },
      });
      return result.response as unknown as ResponseEnvelope;
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        return createErrorResponse(command, createRejectedError("IDEMPOTENCY_KEY_REUSED"));
      }
      return createErrorResponse(command, createInternalError());
    }
  }

  private eventPayload(
    commandType: string,
    payload: { [key: string]: JsonValue },
  ): JsonValue {
    if (commandType === "requirement.submit" || commandType === "delivery.submit") {
      return { summary: payload.summary! };
    }
    if (commandType === "task.rework") return { feedback: payload.feedback! };
    if (commandType === "risk.request") {
      return { riskId: payload.riskId!, description: payload.description! };
    }
    if (commandType === "risk.resolve") {
      return { riskId: payload.riskId!, resolution: payload.resolution! };
    }
    return {};
  }
}
