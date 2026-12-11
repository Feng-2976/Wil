import { VERIFICATION_STATUSES } from "./model.ts";
import type {
  VerificationEvidence,
  VerificationExecutionState,
  VerificationStatus,
} from "./model.ts";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_TEXT_LENGTH = 16_384;
const EVIDENCE_FIELDS = new Set([
  "sessionId",
  "taskId",
  "requirementRevisionId",
  "workspaceRevision",
  "runId",
  "operationId",
  "commandOrMethod",
  "expectedResult",
  "actualResult",
  "coverageBoundary",
  "executionState",
  "status",
]);

export type CreateVerificationEvidenceInput = {
  sessionId: string;
  taskId: string;
  requirementRevisionId: string;
  workspaceRevision: string;
  runId?: string;
  operationId?: string;
  commandOrMethod: string;
  expectedResult: string;
  actualResult: string;
  coverageBoundary: string;
  executionState: VerificationExecutionState;
  status: VerificationStatus;
};

export interface ListVerificationEvidenceInput {
  sessionId: string;
  taskId: string;
  currentRequirementRevisionId: string;
  currentWorkspaceRevision: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireIdentifier(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    throw new TypeError(`${field} must be a valid identifier.`);
  }
}

function requireText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > MAX_TEXT_LENGTH) {
    throw new TypeError(`${field} must be a non-empty string up to ${MAX_TEXT_LENGTH} characters.`);
  }
}

function validateKnownFields(value: Record<string, unknown>, fields: ReadonlySet<string>): void {
  for (const field of Object.keys(value)) {
    if (!fields.has(field)) throw new TypeError(`Unknown field: ${field}.`);
  }
}

export function parseCreateVerificationEvidenceInput(value: unknown): CreateVerificationEvidenceInput {
  if (!isRecord(value)) throw new TypeError("Evidence input must be an object.");
  validateKnownFields(value, EVIDENCE_FIELDS);

  for (const field of ["sessionId", "taskId", "requirementRevisionId", "workspaceRevision"] as const) {
    requireIdentifier(value[field], field);
  }
  for (const field of ["commandOrMethod", "expectedResult", "actualResult", "coverageBoundary"] as const) {
    requireText(value[field], field);
  }
  for (const field of ["runId", "operationId"] as const) {
    if (value[field] !== undefined) requireIdentifier(value[field], field);
  }
  if (value.runId === undefined && value.operationId === undefined) {
    throw new TypeError("Evidence must reference a Run or Operation.");
  }
  if (value.executionState !== "executed" && value.executionState !== "not_run") {
    throw new TypeError("executionState is invalid.");
  }
  if (typeof value.status !== "string" || !VERIFICATION_STATUSES.includes(value.status as VerificationStatus)) {
    throw new TypeError("status is invalid.");
  }
  if (value.status === "passed" && value.executionState !== "executed") {
    throw new TypeError("Evidence cannot pass unless verification was executed.");
  }
  if (value.status === "not_run" && value.executionState !== "not_run") {
    throw new TypeError("not_run evidence must have executionState not_run.");
  }
  if (value.executionState === "not_run" && value.status !== "not_run" && value.status !== "inconclusive") {
    throw new TypeError("Unexecuted evidence must be not_run or inconclusive.");
  }

  return value as CreateVerificationEvidenceInput;
}

export function parseListVerificationEvidenceInput(value: unknown): ListVerificationEvidenceInput {
  if (!isRecord(value)) throw new TypeError("Evidence query must be an object.");
  const fields = new Set([
    "sessionId",
    "taskId",
    "currentRequirementRevisionId",
    "currentWorkspaceRevision",
  ]);
  validateKnownFields(value, fields);
  for (const field of fields) requireIdentifier(value[field], field);
  return value as unknown as ListVerificationEvidenceInput;
}

export function validateStoredEvidence(value: VerificationEvidence): VerificationEvidence {
  const { evidenceId, createdAt, ...input } = value;
  requireIdentifier(evidenceId, "evidenceId");
  if (typeof createdAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(createdAt)
    || new Date(createdAt).toISOString() !== createdAt) {
    throw new TypeError("createdAt must be a UTC ISO-8601 timestamp.");
  }
  return { evidenceId, createdAt, ...parseCreateVerificationEvidenceInput(input) };
}
