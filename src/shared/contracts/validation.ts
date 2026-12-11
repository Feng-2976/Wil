import { PROTOCOL_VERSION } from "./types.ts";
import type {
  ContractCheck,
  ContractError,
  ContractErrorCode,
  EventEnvelope,
  EventSource,
  ExpectedRevisions,
  JsonValue,
  PayloadValidator,
  ProtocolVersion,
  ValidationIssue,
  ValidationIssueCode,
} from "./types.ts";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TYPE_PATTERN = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const SAFE_REASON_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const SAFE_PATH_PATTERN = /^\$?(?:\.[A-Za-z_][A-Za-z0-9_]*|\[\d+\])*$/;
const EVENT_SOURCES = new Set<EventSource>([
  "user",
  "agent",
  "model",
  "workbench",
  "runtime",
  "tool",
  "executor",
  "system",
]);

const ERROR_MESSAGES: Record<ContractErrorCode, string> = {
  VALIDATION_ERROR: "The message did not satisfy the contract.",
  REJECTED: "The operation was rejected.",
  CONFLICT: "The operation conflicts with the current revision.",
  INTERNAL_ERROR: "The operation could not be completed.",
};

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addIssue(
  issues: ValidationIssue[],
  path: string,
  code: ValidationIssueCode,
): void {
  issues.push({ path, code });
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return false;
  const milliseconds = (match[2] ?? "").padEnd(3, "0");
  const normalized = `${match[1]}.${milliseconds}Z`;
  const timestamp = Date.parse(value);
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString() === normalized;
}

function isJsonValue(value: unknown, depth = 0, seen = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (depth > 64 || typeof value !== "object") {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }

  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isJsonValue(item, depth + 1, seen))
    : Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null
      ? Object.values(value).every((item) => isJsonValue(item, depth + 1, seen))
      : false;
  seen.delete(value);
  return valid;
}

function checkProtocolVersion(value: unknown, path: string, issues: ValidationIssue[]): value is ProtocolVersion {
  if (!isRecord(value) || !Number.isSafeInteger(value.major)) {
    addIssue(issues, path, "invalid_type");
    return false;
  }
  if (value.major !== PROTOCOL_VERSION.major) {
    addIssue(issues, `${path}.major`, "unsupported_version");
    return false;
  }
  return true;
}

function checkOptionalIdentifier(
  record: UnknownRecord,
  key: string,
  path: string,
  issues: ValidationIssue[],
): void {
  if (key in record && !isIdentifier(record[key])) {
    addIssue(issues, `${path}.${key}`, "invalid_format");
  }
}

function checkExpectedRevisions(
  value: unknown,
  issues: ValidationIssue[],
): value is ExpectedRevisions {
  if (!isRecord(value)) {
    addIssue(issues, "$.expectedRevisions", "invalid_type");
    return false;
  }

  let valid = true;
  for (const key of ["sessionRevision", "taskRevision", "requirementRevision", "workflowRevision"] as const) {
    if (key in value && !isRevision(value[key])) {
      addIssue(issues, `$.expectedRevisions.${key}`, "invalid_value");
      valid = false;
    }
  }
  return valid;
}

function safeIssueCode(value: unknown): ValidationIssueCode {
  const allowed: readonly ValidationIssueCode[] = [
    "required",
    "invalid_type",
    "invalid_format",
    "unsupported_version",
    "invalid_value",
    "payload_rejected",
    "payload_validator_failed",
  ];
  return allowed.includes(value as ValidationIssueCode) ? value as ValidationIssueCode : "invalid_value";
}

function validationError(issues: readonly ValidationIssue[]): ContractError {
  return {
    code: "VALIDATION_ERROR",
    message: ERROR_MESSAGES.VALIDATION_ERROR,
    issues: issues.map((issue) => ({
      path: SAFE_PATH_PATTERN.test(issue.path) ? issue.path : "$",
      code: safeIssueCode(issue.code),
    })),
  };
}

function fail<T>(issues: readonly ValidationIssue[]): ContractCheck<T> {
  return { ok: false, error: validationError(issues) };
}

function runPayloadValidator(
  validator: PayloadValidator,
  type: string,
  payload: JsonValue,
  path: string,
  issues: ValidationIssue[],
): void {
  try {
    for (const issue of validator(type, payload)) {
      addIssue(issues, `${path}${issue.path.startsWith("$") ? issue.path.slice(1) : `.${issue.path}`}`, issue.code);
    }
  } catch {
    addIssue(issues, path, "payload_validator_failed");
  }
}

export function createRejectedError(reasonCode: string): ContractError {
  return {
    code: "REJECTED",
    message: ERROR_MESSAGES.REJECTED,
    reasonCode: SAFE_REASON_PATTERN.test(reasonCode) ? reasonCode : "UNSPECIFIED",
  };
}

export function createConflictError(
  revisionKind: keyof ExpectedRevisions,
  expectedRevision: number,
  actualRevision: number,
): ContractError {
  return {
    code: "CONFLICT",
    message: ERROR_MESSAGES.CONFLICT,
    revisionKind,
    expectedRevision: isRevision(expectedRevision) ? expectedRevision : 0,
    actualRevision: isRevision(actualRevision) ? actualRevision : 0,
  };
}

export function createInternalError(): ContractError {
  return { code: "INTERNAL_ERROR", message: ERROR_MESSAGES.INTERNAL_ERROR };
}

export function validateCommandEnvelope(
  input: unknown,
  validatePayload: PayloadValidator,
): ContractCheck<import("./types.ts").CommandEnvelope> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(input)) {
    addIssue(issues, "$", "invalid_type");
    return fail(issues);
  }

  checkProtocolVersion(input.protocolVersion, "$.protocolVersion", issues);
  if (input.kind !== "command") addIssue(issues, "$.kind", "invalid_value");
  if (!isIdentifier(input.requestId)) addIssue(issues, "$.requestId", "invalid_format");
  if (!isIdentifier(input.sessionId)) addIssue(issues, "$.sessionId", "invalid_format");
  checkOptionalIdentifier(input, "taskId", "$", issues);

  if (input.expectedRevisions !== undefined) {
    checkExpectedRevisions(input.expectedRevisions, issues);
    const revisions = isRecord(input.expectedRevisions) ? input.expectedRevisions : undefined;
    if (revisions !== undefined
      && ("taskRevision" in revisions || "requirementRevision" in revisions || "workflowRevision" in revisions)
      && !isIdentifier(input.taskId)) {
      addIssue(issues, "$.taskId", "required");
    }
  }

  if (!isRecord(input.command)) {
    addIssue(issues, "$.command", "invalid_type");
  } else {
    if (typeof input.command.type !== "string" || !TYPE_PATTERN.test(input.command.type)) {
      addIssue(issues, "$.command.type", "invalid_format");
    }
    if (!("payload" in input.command) || !isJsonValue(input.command.payload)) {
      addIssue(issues, "$.command.payload", "invalid_value");
    } else if (typeof input.command.type === "string" && TYPE_PATTERN.test(input.command.type)) {
      runPayloadValidator(validatePayload, input.command.type, input.command.payload, "$.command.payload", issues);
    }
  }

  if (issues.length > 0) return fail(issues);
  return { ok: true, value: input as unknown as import("./types.ts").CommandEnvelope };
}

function validateContractError(value: unknown, path: string, issues: ValidationIssue[]): value is ContractError {
  if (!isRecord(value)) {
    addIssue(issues, path, "invalid_type");
    return false;
  }

  const codes: readonly ContractErrorCode[] = ["VALIDATION_ERROR", "REJECTED", "CONFLICT", "INTERNAL_ERROR"];
  if (!codes.includes(value.code as ContractErrorCode)) addIssue(issues, `${path}.code`, "invalid_value");
  if (value.message !== ERROR_MESSAGES[value.code as ContractErrorCode]) addIssue(issues, `${path}.message`, "invalid_value");
  if ("reasonCode" in value && (typeof value.reasonCode !== "string" || !SAFE_REASON_PATTERN.test(value.reasonCode))) {
    addIssue(issues, `${path}.reasonCode`, "invalid_format");
  }
  for (const key of ["expectedRevision", "actualRevision"] as const) {
    if (key in value && !isRevision(value[key])) addIssue(issues, `${path}.${key}`, "invalid_value");
  }
  if ("revisionKind" in value
    && !["sessionRevision", "taskRevision", "requirementRevision", "workflowRevision"].includes(String(value.revisionKind))) {
    addIssue(issues, `${path}.revisionKind`, "invalid_value");
  }
  if ("issues" in value) {
    if (!Array.isArray(value.issues)) {
      addIssue(issues, `${path}.issues`, "invalid_type");
    } else {
      for (let index = 0; index < value.issues.length; index += 1) {
        const issue = value.issues[index];
        if (!isRecord(issue) || typeof issue.path !== "string" || !SAFE_PATH_PATTERN.test(issue.path)
          || !["required", "invalid_type", "invalid_format", "unsupported_version", "invalid_value", "payload_rejected", "payload_validator_failed"].includes(String(issue.code))) {
          addIssue(issues, `${path}.issues[${index}]`, "invalid_value");
        }
      }
    }
  }
  return issues.length === 0;
}

export function validateResponseEnvelope(input: unknown): ContractCheck<import("./types.ts").ResponseEnvelope> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(input)) {
    addIssue(issues, "$", "invalid_type");
    return fail(issues);
  }
  checkProtocolVersion(input.protocolVersion, "$.protocolVersion", issues);
  if (input.kind !== "response") addIssue(issues, "$.kind", "invalid_value");
  if (!isIdentifier(input.requestId)) addIssue(issues, "$.requestId", "invalid_format");
  if (!isIdentifier(input.sessionId)) addIssue(issues, "$.sessionId", "invalid_format");
  checkOptionalIdentifier(input, "taskId", "$", issues);

  if (!isRecord(input.result) || typeof input.result.ok !== "boolean") {
    addIssue(issues, "$.result", "invalid_type");
  } else if (input.result.ok) {
    if (!("value" in input.result) || !isJsonValue(input.result.value)) {
      addIssue(issues, "$.result.value", "invalid_value");
    }
  } else {
    validateContractError(input.result.error, "$.result.error", issues);
  }

  if (issues.length > 0) return fail(issues);
  return { ok: true, value: input as unknown as import("./types.ts").ResponseEnvelope };
}

export function validateEventEnvelope(
  input: unknown,
  validatePayload: PayloadValidator,
): ContractCheck<EventEnvelope> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(input)) {
    addIssue(issues, "$", "invalid_type");
    return fail(issues);
  }
  checkProtocolVersion(input.protocolVersion, "$.protocolVersion", issues);
  if (input.kind !== "event") addIssue(issues, "$.kind", "invalid_value");
  for (const key of ["eventId", "sessionId", "taskId", "agentInstanceId", "runId", "operationId", "artifactId"] as const) {
    if (key === "eventId" || key === "sessionId") {
      if (!isIdentifier(input[key])) addIssue(issues, `$.${key}`, "invalid_format");
    } else {
      checkOptionalIdentifier(input, key, "$", issues);
    }
  }
  if (!isRevision(input.sequence) || input.sequence < 1) addIssue(issues, "$.sequence", "invalid_value");
  if (!isUtcTimestamp(input.occurredAt)) {
    addIssue(issues, "$.occurredAt", "invalid_format");
  }
  if (typeof input.source !== "string" || !EVENT_SOURCES.has(input.source as EventSource)) {
    addIssue(issues, "$.source", "invalid_value");
  }
  if (typeof input.eventType !== "string" || !TYPE_PATTERN.test(input.eventType)) {
    addIssue(issues, "$.eventType", "invalid_format");
  }
  if (!("payload" in input) || !isJsonValue(input.payload)) {
    addIssue(issues, "$.payload", "invalid_value");
  } else if (typeof input.eventType === "string" && TYPE_PATTERN.test(input.eventType)) {
    runPayloadValidator(validatePayload, input.eventType, input.payload, "$.payload", issues);
  }
  if (issues.length > 0) return fail(issues);
  return { ok: true, value: input as unknown as EventEnvelope };
}

export function createErrorResponse(
  command: Pick<import("./types.ts").CommandEnvelope, "requestId" | "sessionId" | "taskId">,
  error: ContractError,
): import("./types.ts").ResponseEnvelope<never> {
  const safeError = sanitizeContractError(error);
  return {
    protocolVersion: PROTOCOL_VERSION,
    kind: "response",
    requestId: command.requestId,
    sessionId: command.sessionId,
    ...(command.taskId === undefined ? {} : { taskId: command.taskId }),
    result: { ok: false, error: safeError },
  };
}

function sanitizeContractError(error: ContractError): ContractError {
  const code = ["VALIDATION_ERROR", "REJECTED", "CONFLICT", "INTERNAL_ERROR"].includes(error.code)
    ? error.code
    : "INTERNAL_ERROR";
  const safe: ContractError = { code, message: ERROR_MESSAGES[code] };
  if (code === "REJECTED" && error.reasonCode !== undefined) {
    safe.reasonCode = SAFE_REASON_PATTERN.test(error.reasonCode) ? error.reasonCode : "UNSPECIFIED";
  }
  if (code === "CONFLICT") {
    if (["sessionRevision", "taskRevision", "requirementRevision", "workflowRevision"].includes(String(error.revisionKind))) {
      safe.revisionKind = error.revisionKind;
    }
    if (isRevision(error.expectedRevision)) safe.expectedRevision = error.expectedRevision;
    if (isRevision(error.actualRevision)) safe.actualRevision = error.actualRevision;
  }
  if (code === "VALIDATION_ERROR" && error.issues !== undefined) {
    safe.issues = error.issues.map((issue) => ({
      path: SAFE_PATH_PATTERN.test(issue.path) ? issue.path : "$",
      code: ["required", "invalid_type", "invalid_format", "unsupported_version", "invalid_value", "payload_rejected", "payload_validator_failed"].includes(issue.code)
        ? safeIssueCode(issue.code)
        : "invalid_value",
    }));
  }
  return safe;
}
