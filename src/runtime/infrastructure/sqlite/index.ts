import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { PROTOCOL_VERSION } from "../../../shared/contracts/types.ts";
import type { EventEnvelope, EventSource, Identifier, JsonValue } from "../../../shared/contracts/types.ts";
import { TASK_CONTROL_STATES, isTaskControlState } from "../../domain/index.ts";
import type { TaskControlState } from "../../domain/index.ts";
import type { VerificationEvidence } from "../../verification/model.ts";

const TASK_CONTROL_STATE_SQL = TASK_CONTROL_STATES.map((state) => `'${state}'`).join(", ");

const MIGRATIONS = [
  {
    version: 1,
    sql: `
      CREATE TABLE sessions (
        session_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        last_event_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_event_sequence >= 0)
      ) STRICT;

      CREATE TABLE context_events (
        event_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence >= 1),
        occurred_at TEXT NOT NULL,
        source TEXT NOT NULL,
        event_type TEXT NOT NULL,
        task_id TEXT,
        agent_instance_id TEXT,
        run_id TEXT,
        operation_id TEXT,
        artifact_id TEXT,
        payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
        PRIMARY KEY (session_id, sequence),
        UNIQUE (session_id, event_id),
        FOREIGN KEY (session_id) REFERENCES sessions(session_id)
      ) STRICT;

      CREATE TABLE idempotency_requests (
        scope TEXT NOT NULL,
        request_id TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        result_json TEXT NOT NULL CHECK (json_valid(result_json)),
        created_at TEXT NOT NULL,
        PRIMARY KEY (scope, request_id)
      ) STRICT;

      CREATE INDEX context_events_by_type
        ON context_events (session_id, event_type, sequence);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE tasks (
        task_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        sequence_number INTEGER NOT NULL CHECK (sequence_number >= 1),
        control_state TEXT NOT NULL CHECK (control_state IN (${TASK_CONTROL_STATE_SQL})),
        revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
        created_at TEXT NOT NULL,
        PRIMARY KEY (session_id, task_id),
        UNIQUE (session_id, sequence_number),
        FOREIGN KEY (session_id) REFERENCES sessions(session_id)
      ) STRICT;

      INSERT INTO tasks (
        task_id, session_id, sequence_number, control_state, revision, created_at
      )
      SELECT
        task_id,
        session_id,
        ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY MIN(sequence)),
        'clarifying',
        0,
        MIN(occurred_at)
      FROM context_events
      WHERE task_id IS NOT NULL
      GROUP BY session_id, task_id;

      ALTER TABLE context_events RENAME TO context_events_v1;

      CREATE TABLE context_events (
        event_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence >= 1),
        occurred_at TEXT NOT NULL,
        source TEXT NOT NULL,
        event_type TEXT NOT NULL,
        task_id TEXT,
        agent_instance_id TEXT,
        run_id TEXT,
        operation_id TEXT,
        artifact_id TEXT,
        payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
        PRIMARY KEY (session_id, sequence),
        UNIQUE (session_id, event_id),
        FOREIGN KEY (session_id) REFERENCES sessions(session_id),
        FOREIGN KEY (session_id, task_id) REFERENCES tasks(session_id, task_id)
      ) STRICT;

      INSERT INTO context_events (
        event_id, session_id, sequence, occurred_at, source, event_type,
        task_id, agent_instance_id, run_id, operation_id, artifact_id, payload_json
      )
      SELECT
        event_id, session_id, sequence, occurred_at, source, event_type,
        task_id, agent_instance_id, run_id, operation_id, artifact_id, payload_json
      FROM context_events_v1;

      DROP TABLE context_events_v1;

      CREATE INDEX context_events_by_type
        ON context_events (session_id, event_type, sequence);

      CREATE TABLE task_context_marks (
        session_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        marked_at TEXT NOT NULL,
        marked_by TEXT NOT NULL,
        PRIMARY KEY (session_id, task_id, event_id),
        FOREIGN KEY (session_id, task_id) REFERENCES tasks(session_id, task_id),
        FOREIGN KEY (session_id, event_id) REFERENCES context_events(session_id, event_id)
      ) STRICT;
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE task_decisions (
        session_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        risk_id TEXT NOT NULL,
        description TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        PRIMARY KEY (session_id, task_id),
        FOREIGN KEY (session_id, task_id) REFERENCES tasks(session_id, task_id)
      ) STRICT;

      INSERT INTO task_decisions (session_id, task_id, risk_id, description, requested_at)
      SELECT task.session_id, task.task_id,
        json_extract(requested.payload_json, '$.riskId'),
        json_extract(requested.payload_json, '$.description'),
        requested.occurred_at
      FROM tasks AS task
      JOIN context_events AS requested
        ON requested.session_id = task.session_id
        AND requested.task_id = task.task_id
        AND requested.event_type = 'risk.requested'
      WHERE task.control_state = 'awaiting_user_decision'
        AND requested.sequence = (
          SELECT MAX(candidate.sequence)
          FROM context_events AS candidate
          WHERE candidate.session_id = task.session_id
            AND candidate.task_id = task.task_id
            AND candidate.event_type IN ('risk.requested', 'risk.resolved')
        )
        AND json_type(requested.payload_json, '$.riskId') = 'text'
        AND json_type(requested.payload_json, '$.description') = 'text';
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE verification_evidence (
        evidence_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        requirement_revision_id TEXT NOT NULL,
        workspace_revision TEXT NOT NULL,
        run_id TEXT,
        operation_id TEXT,
        command_or_method TEXT NOT NULL,
        expected_result TEXT NOT NULL,
        actual_result TEXT NOT NULL,
        coverage_boundary TEXT NOT NULL,
        execution_state TEXT NOT NULL CHECK (execution_state IN ('executed', 'not_run')),
        status TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'not_run', 'inconclusive')),
        created_at TEXT NOT NULL,
        CHECK (run_id IS NOT NULL OR operation_id IS NOT NULL),
        CHECK (status != 'passed' OR execution_state = 'executed'),
        CHECK (status != 'not_run' OR execution_state = 'not_run'),
        CHECK (execution_state != 'not_run' OR status IN ('not_run', 'inconclusive')),
        FOREIGN KEY (session_id, task_id) REFERENCES tasks(session_id, task_id)
      ) STRICT;

      CREATE INDEX verification_evidence_by_task
        ON verification_evidence (session_id, task_id, created_at, evidence_id);
      CREATE INDEX verification_evidence_by_revisions
        ON verification_evidence (session_id, task_id, requirement_revision_id, workspace_revision);
    `,
  },
] as const;

export type NewVerificationEvidence = VerificationEvidence;

export interface CreateSessionInput {
  scope: Identifier;
  requestId: Identifier;
  sessionId: Identifier;
  createdAt?: string;
}

export interface StoredSession {
  sessionId: Identifier;
  createdAt: string;
  lastEventSequence: number;
}

export interface CreateTaskInput {
  scope: Identifier;
  requestId: Identifier;
  sessionId: Identifier;
  taskId: Identifier;
  controlState?: TaskControlState;
  createdAt?: string;
}

export interface StoredTask {
  taskId: Identifier;
  sessionId: Identifier;
  sequenceNumber: number;
  controlState: TaskControlState;
  revision: number;
  createdAt: string;
}

export interface MarkTaskContextInput {
  sessionId: Identifier;
  taskId: Identifier;
  eventId: Identifier;
  markedBy: Identifier;
  markedAt?: string;
}

export interface AppendContextEventInput {
  scope: Identifier;
  requestId: Identifier;
  sessionId: Identifier;
  source: EventSource;
  eventType: string;
  payload: JsonValue;
  occurredAt?: string;
  eventId?: Identifier;
  taskId?: Identifier;
  agentInstanceId?: Identifier;
  runId?: Identifier;
  operationId?: Identifier;
  artifactId?: Identifier;
}

export interface TaskCommandSnapshot {
  session: StoredSession | undefined;
  task: StoredTask | undefined;
  pendingRisk: { riskId: Identifier; description: string } | undefined;
}

export interface TaskCommandEvent {
  source: EventSource;
  eventType: string;
  payload: JsonValue;
}

export interface TaskCommandDecision {
  response: JsonValue;
  createTask?: Omit<CreateTaskInput, "scope" | "requestId">;
  nextControlState?: TaskControlState;
  createPendingRisk?: { riskId: Identifier; description: string; requestedAt: string };
  resolvePendingRiskId?: Identifier;
  removePendingRiskId?: Identifier;
  event?: TaskCommandEvent;
}

export interface ExecuteTaskCommandInput {
  scope: Identifier;
  requestId: Identifier;
  request: JsonValue;
  sessionId: Identifier;
  taskId?: Identifier;
  decide: (snapshot: TaskCommandSnapshot) => TaskCommandDecision;
}

export interface ExecuteTaskCommandResult {
  response: JsonValue;
  replayed: boolean;
  task?: StoredTask;
  event?: EventEnvelope;
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super("The idempotency key was already used with different input.");
    this.name = "IdempotencyConflictError";
  }
}

export class SqliteEventStore {
  private constructor(private readonly database: Database.Database) {}

  static open(databasePath = ":memory:"): SqliteEventStore {
    const database = new Database(databasePath);
    database.pragma("foreign_keys = ON");
    database.pragma("busy_timeout = 5000");
    database.pragma("journal_mode = WAL");
    const store = new SqliteEventStore(database);
    store.migrate();
    return store;
  }

  get journalMode(): string {
    return String(this.database.pragma("journal_mode", { simple: true }));
  }

  get schemaVersion(): number {
    return Number(this.database.pragma("user_version", { simple: true }));
  }

  migrate(): void {
    for (const migration of MIGRATIONS) {
      if (this.schemaVersion >= migration.version) continue;
      this.database.transaction(() => {
        if (this.schemaVersion >= migration.version) return;
        this.database.exec(migration.sql);
        this.database.pragma(`user_version = ${migration.version}`);
      })();
    }
  }

  createSession(input: CreateSessionInput): StoredSession {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const request = {
      sessionId: input.sessionId,
      ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
    };

    return this.withIdempotency(
      input.scope,
      input.requestId,
      request,
      () => {
        this.database.prepare(
          "INSERT INTO sessions (session_id, created_at) VALUES (?, ?)",
        ).run(input.sessionId, createdAt);
        return {
          sessionId: input.sessionId,
          createdAt,
          lastEventSequence: 0,
        };
      },
    );
  }

  createTask(input: CreateTaskInput): StoredTask {
    const controlState = input.controlState ?? "clarifying";
    if (!isTaskControlState(controlState)) {
      throw new TypeError("Invalid Task control state.");
    }

    const createdAt = input.createdAt ?? new Date().toISOString();
    const request = {
      sessionId: input.sessionId,
      taskId: input.taskId,
      controlState,
      ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
    };

    return this.withIdempotency(input.scope, input.requestId, request, () => {
      const sequence = this.database.prepare(
        `SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next_sequence
         FROM tasks
         WHERE session_id = ?`,
      ).get(input.sessionId) as { next_sequence: number };

      const task: StoredTask = {
        taskId: input.taskId,
        sessionId: input.sessionId,
        sequenceNumber: sequence.next_sequence,
        controlState,
        revision: 0,
        createdAt,
      };
      this.database.prepare(
        `INSERT INTO tasks (task_id, session_id, sequence_number, control_state, revision, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(task.taskId, task.sessionId, task.sequenceNumber, task.controlState, task.revision, task.createdAt);
      return task;
    });
  }

  markTaskContext(input: MarkTaskContextInput): void {
    const markedAt = input.markedAt ?? new Date().toISOString();
    this.database.prepare(
      `INSERT INTO task_context_marks (session_id, task_id, event_id, marked_at, marked_by)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (session_id, task_id, event_id) DO NOTHING`,
    ).run(input.sessionId, input.taskId, input.eventId, markedAt, input.markedBy);
  }

  createVerificationEvidence(evidence: NewVerificationEvidence): void {
    this.database.prepare(
      `INSERT INTO verification_evidence (
        evidence_id, session_id, task_id, requirement_revision_id, workspace_revision,
        run_id, operation_id, command_or_method, expected_result, actual_result,
        coverage_boundary, execution_state, status, created_at
      ) VALUES (
        @evidenceId, @sessionId, @taskId, @requirementRevisionId, @workspaceRevision,
        @runId, @operationId, @commandOrMethod, @expectedResult, @actualResult,
        @coverageBoundary, @executionState, @status, @createdAt
      )`,
    ).run({
      evidenceId: evidence.evidenceId,
      sessionId: evidence.sessionId,
      taskId: evidence.taskId,
      requirementRevisionId: evidence.requirementRevisionId,
      workspaceRevision: evidence.workspaceRevision,
      runId: evidence.runId ?? null,
      operationId: evidence.operationId ?? null,
      commandOrMethod: evidence.commandOrMethod,
      expectedResult: evidence.expectedResult,
      actualResult: evidence.actualResult,
      coverageBoundary: evidence.coverageBoundary,
      executionState: evidence.executionState,
      status: evidence.status,
      createdAt: evidence.createdAt,
    });
  }

  listVerificationEvidence(sessionId: Identifier, taskId: Identifier): VerificationEvidence[] {
    const rows = this.database.prepare(
      `SELECT evidence_id, session_id, task_id, requirement_revision_id, workspace_revision,
        run_id, operation_id, command_or_method, expected_result, actual_result,
        coverage_boundary, execution_state, status, created_at
       FROM verification_evidence
       WHERE session_id = ? AND task_id = ?
       ORDER BY created_at, evidence_id`,
    ).all(sessionId, taskId) as Array<{
      evidence_id: string;
      session_id: string;
      task_id: string;
      requirement_revision_id: string;
      workspace_revision: string;
      run_id: string | null;
      operation_id: string | null;
      command_or_method: string;
      expected_result: string;
      actual_result: string;
      coverage_boundary: string;
      execution_state: VerificationEvidence["executionState"];
      status: VerificationEvidence["status"];
      created_at: string;
    }>;
    return rows.map((row) => ({
      evidenceId: row.evidence_id,
      sessionId: row.session_id,
      taskId: row.task_id,
      requirementRevisionId: row.requirement_revision_id,
      workspaceRevision: row.workspace_revision,
      ...(row.run_id === null ? {} : { runId: row.run_id }),
      ...(row.operation_id === null ? {} : { operationId: row.operation_id }),
      commandOrMethod: row.command_or_method,
      expectedResult: row.expected_result,
      actualResult: row.actual_result,
      coverageBoundary: row.coverage_boundary,
      executionState: row.execution_state,
      status: row.status,
      createdAt: row.created_at,
    }));
  }

  appendContextEvent(input: AppendContextEventInput): EventEnvelope {
    const occurredAt = input.occurredAt ?? new Date().toISOString();
    const eventId = input.eventId ?? randomUUID();
    const request = {
      sessionId: input.sessionId,
      source: input.source,
      eventType: input.eventType,
      payload: input.payload,
      ...(input.occurredAt === undefined ? {} : { occurredAt: input.occurredAt }),
      ...(input.eventId === undefined ? {} : { eventId: input.eventId }),
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      ...(input.agentInstanceId === undefined ? {} : { agentInstanceId: input.agentInstanceId }),
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
      ...(input.artifactId === undefined ? {} : { artifactId: input.artifactId }),
    };

    return this.withIdempotency(input.scope, input.requestId, request, () => {
      const session = this.database.prepare(
        `UPDATE sessions
         SET last_event_sequence = last_event_sequence + 1
         WHERE session_id = ?
         RETURNING last_event_sequence`,
      ).get(input.sessionId) as { last_event_sequence: number } | undefined;

      if (session === undefined) throw new Error("Session does not exist.");

      const event: EventEnvelope = {
        protocolVersion: PROTOCOL_VERSION,
        kind: "event",
        eventId,
        sessionId: input.sessionId,
        sequence: session.last_event_sequence,
        occurredAt,
        source: input.source,
        eventType: input.eventType,
        ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
        ...(input.agentInstanceId === undefined ? {} : { agentInstanceId: input.agentInstanceId }),
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
        ...(input.artifactId === undefined ? {} : { artifactId: input.artifactId }),
        payload: input.payload,
      };

      this.database.prepare(
        `INSERT INTO context_events (
          event_id, session_id, sequence, occurred_at, source, event_type,
          task_id, agent_instance_id, run_id, operation_id, artifact_id, payload_json
        ) VALUES (
          @eventId, @sessionId, @sequence, @occurredAt, @source, @eventType,
          @taskId, @agentInstanceId, @runId, @operationId, @artifactId, @payloadJson
        )`,
      ).run({
        eventId,
        sessionId: input.sessionId,
        sequence: event.sequence,
        occurredAt,
        source: input.source,
        eventType: input.eventType,
        taskId: input.taskId ?? null,
        agentInstanceId: input.agentInstanceId ?? null,
        runId: input.runId ?? null,
        operationId: input.operationId ?? null,
        artifactId: input.artifactId ?? null,
        payloadJson: JSON.stringify(input.payload),
      });

      return event;
    });
  }

  executeTaskCommand(input: ExecuteTaskCommandInput): ExecuteTaskCommandResult {
    const requestHash = createHash("sha256").update(canonicalJson(input.request)).digest("hex");
    return this.database.transaction(() => {
      const previous = this.database.prepare(
        `SELECT request_hash, result_json
         FROM idempotency_requests
         WHERE scope = ? AND request_id = ?`,
      ).get(input.scope, input.requestId) as { request_hash: string; result_json: string } | undefined;

      if (previous !== undefined) {
        if (previous.request_hash !== requestHash) throw new IdempotencyConflictError();
        return {
          response: JSON.parse(previous.result_json) as JsonValue,
          replayed: true,
        };
      }

      const sessionRow = this.database.prepare(
        `SELECT session_id, created_at, last_event_sequence
         FROM sessions WHERE session_id = ?`,
      ).get(input.sessionId) as {
        session_id: string;
        created_at: string;
        last_event_sequence: number;
      } | undefined;
      const taskRow = input.taskId === undefined
        ? undefined
        : this.database.prepare(
          `SELECT task_id, session_id, sequence_number, control_state, revision, created_at
           FROM tasks WHERE session_id = ? AND task_id = ?`,
        ).get(input.sessionId, input.taskId) as {
          task_id: string;
          session_id: string;
          sequence_number: number;
          control_state: TaskControlState;
          revision: number;
          created_at: string;
        } | undefined;
      const pendingRiskRow = input.taskId === undefined
        ? undefined
        : this.database.prepare(
          `SELECT risk_id, description FROM task_decisions
           WHERE session_id = ? AND task_id = ?`,
        ).get(input.sessionId, input.taskId) as { risk_id: string; description: string } | undefined;

      const decision = input.decide({
        session: sessionRow === undefined ? undefined : {
          sessionId: sessionRow.session_id,
          createdAt: sessionRow.created_at,
          lastEventSequence: sessionRow.last_event_sequence,
        },
        task: taskRow === undefined ? undefined : {
          taskId: taskRow.task_id,
          sessionId: taskRow.session_id,
          sequenceNumber: taskRow.sequence_number,
          controlState: taskRow.control_state,
          revision: taskRow.revision,
          createdAt: taskRow.created_at,
        },
        pendingRisk: pendingRiskRow === undefined ? undefined : {
          riskId: pendingRiskRow.risk_id,
          description: pendingRiskRow.description,
        },
      });

      let task: StoredTask | undefined;
      if (decision.createTask !== undefined) {
        const createdAt = decision.createTask.createdAt ?? new Date().toISOString();
        const nextSequence = this.database.prepare(
          `SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next_sequence
           FROM tasks WHERE session_id = ?`,
        ).get(decision.createTask.sessionId) as { next_sequence: number };
        task = {
          taskId: decision.createTask.taskId,
          sessionId: decision.createTask.sessionId,
          sequenceNumber: nextSequence.next_sequence,
          controlState: decision.createTask.controlState ?? "clarifying",
          revision: 0,
          createdAt,
        };
        this.database.prepare(
          `INSERT INTO tasks (task_id, session_id, sequence_number, control_state, revision, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(task.taskId, task.sessionId, task.sequenceNumber, task.controlState, task.revision, task.createdAt);
      } else if (decision.nextControlState !== undefined && taskRow !== undefined) {
        this.database.prepare(
          `UPDATE tasks SET control_state = ?, revision = revision + 1
           WHERE session_id = ? AND task_id = ? AND revision = ?`,
        ).run(decision.nextControlState, taskRow.session_id, taskRow.task_id, taskRow.revision);
        task = {
          taskId: taskRow.task_id,
          sessionId: taskRow.session_id,
          sequenceNumber: taskRow.sequence_number,
          controlState: decision.nextControlState,
          revision: taskRow.revision + 1,
          createdAt: taskRow.created_at,
        };
      } else if (taskRow !== undefined) {
        task = {
          taskId: taskRow.task_id,
          sessionId: taskRow.session_id,
          sequenceNumber: taskRow.sequence_number,
          controlState: taskRow.control_state,
          revision: taskRow.revision,
          createdAt: taskRow.created_at,
        };
      }

      if (decision.createPendingRisk !== undefined) {
        this.database.prepare(
          `INSERT INTO task_decisions (session_id, task_id, risk_id, description, requested_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(input.sessionId, input.taskId,
          decision.createPendingRisk.riskId, decision.createPendingRisk.description,
          decision.createPendingRisk.requestedAt);
      }
      if (decision.resolvePendingRiskId !== undefined) {
        const resolved = this.database.prepare(
          `DELETE FROM task_decisions
           WHERE session_id = ? AND task_id = ? AND risk_id = ?`,
        ).run(input.sessionId, input.taskId, decision.resolvePendingRiskId);
        if (resolved.changes !== 1) throw new Error("Pending risk changed during command execution.");
      }
      if (decision.removePendingRiskId !== undefined) {
        const removed = this.database.prepare(
          `DELETE FROM task_decisions
           WHERE session_id = ? AND task_id = ? AND risk_id = ?`,
        ).run(input.sessionId, input.taskId, decision.removePendingRiskId);
        if (removed.changes !== 1) throw new Error("Pending risk changed during command execution.");
      }

      let event: EventEnvelope | undefined;
      if (decision.event !== undefined) {
        const sequenceRow = this.database.prepare(
          `UPDATE sessions SET last_event_sequence = last_event_sequence + 1
           WHERE session_id = ? RETURNING last_event_sequence`,
        ).get(input.sessionId) as { last_event_sequence: number } | undefined;
        if (sequenceRow === undefined) throw new Error("Session does not exist.");

        event = {
          protocolVersion: PROTOCOL_VERSION,
          kind: "event",
          eventId: randomUUID(),
          sessionId: input.sessionId,
          sequence: sequenceRow.last_event_sequence,
          occurredAt: new Date().toISOString(),
          source: decision.event.source,
          eventType: decision.event.eventType,
          ...(task === undefined ? {} : { taskId: task.taskId }),
          payload: decision.event.payload,
        };
        this.database.prepare(
          `INSERT INTO context_events (
            event_id, session_id, sequence, occurred_at, source, event_type,
            task_id, agent_instance_id, run_id, operation_id, artifact_id, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)`,
        ).run(
          event.eventId,
          event.sessionId,
          event.sequence,
          event.occurredAt,
          event.source,
          event.eventType,
          event.taskId ?? null,
          JSON.stringify(event.payload),
        );
      }

      this.database.prepare(
        `INSERT INTO idempotency_requests (scope, request_id, request_hash, result_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(input.scope, input.requestId, requestHash, JSON.stringify(decision.response), new Date().toISOString());

      return {
        response: decision.response,
        replayed: false,
        ...(task === undefined ? {} : { task }),
        ...(event === undefined ? {} : { event }),
      };
    }).immediate();
  }

  close(): void {
    this.database.close();
  }

  private withIdempotency<T extends StoredSession | StoredTask | EventEnvelope>(
    scope: Identifier,
    requestId: Identifier,
    request: JsonValue,
    operation: () => T,
  ): T {
    const requestHash = createHash("sha256").update(canonicalJson(request)).digest("hex");
    return this.database.transaction(() => {
      const previous = this.database.prepare(
        `SELECT request_hash, result_json
         FROM idempotency_requests
         WHERE scope = ? AND request_id = ?`,
      ).get(scope, requestId) as { request_hash: string; result_json: string } | undefined;

      if (previous !== undefined) {
        if (previous.request_hash !== requestHash) throw new IdempotencyConflictError();
        return JSON.parse(previous.result_json) as T;
      }

      const result = operation();
      this.database.prepare(
        `INSERT INTO idempotency_requests (scope, request_id, request_hash, result_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(scope, requestId, requestHash, JSON.stringify(result), new Date().toISOString());
      return result;
    }).immediate();
  }
}

function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key]!)}`);
  return `{${entries.join(",")}}`;
}
