export const PROTOCOL_VERSION = Object.freeze({ major: 1 });

export type ProtocolVersion = typeof PROTOCOL_VERSION;
export type Identifier = string;

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface ExpectedRevisions {
  /** Compare-and-swap preconditions for resources addressed by this command. */
  sessionRevision?: number;
  taskRevision?: number;
  requirementRevision?: number;
  workflowRevision?: number;
}

export interface CommandEnvelope {
  protocolVersion: ProtocolVersion;
  kind: "command";
  /** Keep stable when retrying the same logical command. Persistence enforces deduplication. */
  requestId: Identifier;
  sessionId: Identifier;
  /** When present, the application layer verifies that this Task belongs to sessionId. */
  taskId?: Identifier;
  expectedRevisions?: ExpectedRevisions;
  command: {
    type: string;
    payload: JsonValue;
  };
}

export type ContractErrorCode =
  | "VALIDATION_ERROR"
  | "REJECTED"
  | "CONFLICT"
  | "INTERNAL_ERROR";

export type ValidationIssueCode =
  | "required"
  | "invalid_type"
  | "invalid_format"
  | "unsupported_version"
  | "invalid_value"
  | "payload_rejected"
  | "payload_validator_failed";

export interface ValidationIssue {
  path: string;
  code: ValidationIssueCode;
}

export interface ContractError {
  code: ContractErrorCode;
  message: string;
  reasonCode?: string;
  revisionKind?: keyof ExpectedRevisions;
  issues?: ValidationIssue[];
  expectedRevision?: number;
  actualRevision?: number;
}

export type CommandResult<T extends JsonValue = JsonValue> =
  | { ok: true; value: T }
  | { ok: false; error: ContractError };

export interface ResponseEnvelope<T extends JsonValue = JsonValue> {
  protocolVersion: ProtocolVersion;
  kind: "response";
  requestId: Identifier;
  sessionId: Identifier;
  taskId?: Identifier;
  result: CommandResult<T>;
}

export type EventSource =
  | "user"
  | "agent"
  | "model"
  | "workbench"
  | "runtime"
  | "tool"
  | "executor"
  | "system";

export interface EventEnvelope {
  protocolVersion: ProtocolVersion;
  kind: "event";
  eventId: Identifier;
  sessionId: Identifier;
  /** Monotonically increasing, one-based position within sessionId. */
  sequence: number;
  /** UTC ISO-8601 timestamp. */
  occurredAt: string;
  source: EventSource;
  eventType: string;
  taskId?: Identifier;
  agentInstanceId?: Identifier;
  runId?: Identifier;
  operationId?: Identifier;
  artifactId?: Identifier;
  payload: JsonValue;
}

export type ContractCheck<T> =
  | { ok: true; value: T }
  | { ok: false; error: ContractError };

export type PayloadValidator = (
  type: string,
  payload: JsonValue,
) => readonly ValidationIssue[];
