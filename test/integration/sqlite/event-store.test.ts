import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  IdempotencyConflictError,
  SqliteEventStore,
} from "../../../src/runtime/infrastructure/sqlite/index.ts";

function createMemoryStore(): SqliteEventStore {
  return SqliteEventStore.open();
}

function createSession(store: SqliteEventStore, sessionId = "session-1"): void {
  store.createSession({
    scope: "session.create",
    requestId: `create-${sessionId}`,
    sessionId,
    createdAt: "2026-12-11T00:00:00.000Z",
  });
}

function appendInput(requestId: string, payload: { text: string }) {
  return {
    scope: "session:event",
    requestId,
    sessionId: "session-1",
    source: "user" as const,
    eventType: "message.created",
    payload,
  };
}

test("applies versioned migrations idempotently across store restarts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "wil-sqlite-"));
  const databasePath = join(directory, "state.sqlite");

  try {
    const firstStart = SqliteEventStore.open(databasePath);
    assert.equal(firstStart.schemaVersion, 4);
    firstStart.migrate();
    assert.equal(firstStart.schemaVersion, 4);
    firstStart.close();

    const secondStart = SqliteEventStore.open(databasePath);
    assert.equal(secondStart.schemaVersion, 4);
    createSession(secondStart);
    secondStart.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("upgrades a version 1 database while preserving events and idempotency data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "wil-sqlite-upgrade-"));
  const databasePath = join(directory, "state.sqlite");
  const legacy = new Database(databasePath);

  try {
    legacy.exec(`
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
      INSERT INTO sessions (session_id, created_at, last_event_sequence)
        VALUES ('session-legacy', '2026-12-10T00:00:00.000Z', 1);
      INSERT INTO context_events (
        event_id, session_id, sequence, occurred_at, source, event_type, task_id,
        agent_instance_id, run_id, operation_id, artifact_id, payload_json
      ) VALUES (
        'event-legacy', 'session-legacy', 1, '2026-12-10T00:01:00.000Z',
        'user', 'message.created', 'task-legacy', NULL, NULL, NULL, NULL,
        '{"text":"preserve me"}'
      );
      INSERT INTO idempotency_requests (scope, request_id, request_hash, result_json, created_at)
        VALUES ('legacy', 'request-legacy', 'hash-legacy', '{"ok":true}', '2026-12-10T00:02:00.000Z');
      PRAGMA user_version = 1;
    `);
    legacy.close();

    const store = SqliteEventStore.open(databasePath);
    try {
      assert.equal(store.schemaVersion, 4);
      const verifier = new Database(databasePath);
      try {
        const event = verifier.prepare(
          "SELECT event_id, session_id, sequence, task_id, payload_json FROM context_events",
        ).get() as Record<string, unknown>;
        assert.deepEqual(event, {
          event_id: "event-legacy",
          session_id: "session-legacy",
          sequence: 1,
          task_id: "task-legacy",
          payload_json: '{"text":"preserve me"}',
        });
        const task = verifier.prepare(
          "SELECT task_id, session_id, sequence_number, control_state FROM tasks",
        ).get() as Record<string, unknown>;
        assert.deepEqual(task, {
          task_id: "task-legacy",
          session_id: "session-legacy",
          sequence_number: 1,
          control_state: "clarifying",
        });
        assert.equal(verifier.prepare(
          "SELECT result_json FROM idempotency_requests WHERE request_id = 'request-legacy'",
        ).pluck().get(), '{"ok":true}');
        const foreignKeyIssues = verifier.pragma("foreign_key_check") as unknown[];
        assert.equal(foreignKeyIssues.length, 0);
        const index = verifier.prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'index' AND name = 'context_events_by_type'",
        ).get() as { count: number };
        assert.equal(index.count, 1);
        const evidenceTable = verifier.prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'verification_evidence'",
        ).get() as { count: number };
        assert.equal(evidenceTable.count, 1);
      } finally {
        verifier.close();
      }
    } finally {
      store.close();
    }
  } finally {
    if (legacy.open) legacy.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("upgrades a version 3 database to version 4 and creates the evidence table", async () => {
  const directory = await mkdtemp(join(tmpdir(), "wil-sqlite-v3-upgrade-"));
  const databasePath = join(directory, "state.sqlite");

  try {
    const initial = SqliteEventStore.open(databasePath);
    createSession(initial, "session-v3");
    initial.close();

    const legacy = new Database(databasePath);
    legacy.exec("DROP TABLE verification_evidence; PRAGMA user_version = 3;");
    legacy.close();

    const store = SqliteEventStore.open(databasePath);
    try {
      assert.equal(store.schemaVersion, 4);
      assert.equal(store.listVerificationEvidence("session-v3", "task-v3").length, 0);
      const verifier = new Database(databasePath);
      try {
        const table = verifier.prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'verification_evidence'",
        ).get() as { count: number };
        assert.equal(table.count, 1);
        assert.equal((verifier.pragma("foreign_key_check") as unknown[]).length, 0);
      } finally {
        verifier.close();
      }
    } finally {
      store.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("creates Tasks idempotently with a unique Session sequence and domain control state", () => {
  const store = createMemoryStore();
  try {
    createSession(store);
    createSession(store, "session-2");

    const first = store.createTask({
      scope: "task.create",
      requestId: "create-task-1",
      sessionId: "session-1",
      taskId: "task-1",
      createdAt: "2026-12-11T00:00:00.000Z",
    });
    const replay = store.createTask({
      scope: "task.create",
      requestId: "create-task-1",
      sessionId: "session-1",
      taskId: "task-1",
      createdAt: "2026-12-11T00:00:00.000Z",
    });
    const second = store.createTask({
      scope: "task.create",
      requestId: "create-task-2",
      sessionId: "session-1",
      taskId: "task-2",
      controlState: "awaiting_requirement_approval",
    });
    const otherSession = store.createTask({
      scope: "task.create",
      requestId: "create-task-3",
      sessionId: "session-2",
      taskId: "task-3",
    });

    assert.deepEqual(replay, first);
    assert.equal(first.sequenceNumber, 1);
    assert.equal(first.controlState, "clarifying");
    assert.equal(first.revision, 0);
    assert.equal(second.sequenceNumber, 2);
    assert.equal(second.controlState, "awaiting_requirement_approval");
    assert.equal(otherSession.sequenceNumber, 1);
    assert.throws(() => store.createTask({
      scope: "task.create",
      requestId: "create-task-1",
      sessionId: "session-1",
      taskId: "task-1",
      controlState: "active",
      createdAt: "2026-12-11T00:00:00.000Z",
    }), IdempotencyConflictError);
  } finally {
    store.close();
  }
});

test("stores explicit Task context marks and rejects event or Task links across Sessions", () => {
  const store = createMemoryStore();
  try {
    createSession(store);
    createSession(store, "session-2");
    store.createTask({
      scope: "task.create",
      requestId: "task-session-1",
      sessionId: "session-1",
      taskId: "task-1",
    });
    store.createTask({
      scope: "task.create",
      requestId: "task-session-2",
      sessionId: "session-2",
      taskId: "task-2",
    });
    const historicalEvent = store.appendContextEvent(appendInput("historical", { text: "context" }));
    const foreignEvent = store.appendContextEvent({
      ...appendInput("foreign-event", { text: "other session" }),
      sessionId: "session-2",
    });

    store.markTaskContext({
      sessionId: "session-1",
      taskId: "task-1",
      eventId: historicalEvent.eventId,
      markedBy: "user",
      markedAt: "2026-12-11T00:00:00.000Z",
    });
    assert.doesNotThrow(() => store.markTaskContext({
      sessionId: "session-1",
      taskId: "task-1",
      eventId: historicalEvent.eventId,
      markedBy: "user",
    }));
    assert.throws(() => store.markTaskContext({
      sessionId: "session-1",
      taskId: "task-1",
      eventId: foreignEvent.eventId,
      markedBy: "user",
    }), /FOREIGN KEY constraint failed/);
    assert.throws(() => store.appendContextEvent({
      ...appendInput("cross-session-task", { text: "invalid task link" }),
      taskId: "task-2",
    }), /FOREIGN KEY constraint failed/);
  } finally {
    store.close();
  }
});

test("enables SQLite WAL for file-backed databases", async () => {
  const directory = await mkdtemp(join(tmpdir(), "wil-sqlite-wal-"));
  const store = SqliteEventStore.open(join(directory, "wal.sqlite"));

  try {
    assert.equal(store.journalMode, "wal");
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("creates sessions idempotently and allocates monotonic sequences for concurrent appends", async () => {
  const store = createMemoryStore();
  try {
    const initial = store.createSession({
      scope: "session.create",
      requestId: "create-replay",
      sessionId: "session-1",
    });
    const replay = store.createSession({
      scope: "session.create",
      requestId: "create-replay",
      sessionId: "session-1",
    });
    assert.deepEqual(replay, initial);

    const events = await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        store.appendContextEvent(appendInput(`event-${index}`, { text: `message-${index}` })),
      ),
    );
    assert.deepEqual(events.map((event) => event.sequence).sort((a, b) => a - b),
      Array.from({ length: 40 }, (_, index) => index + 1));
  } finally {
    store.close();
  }
});

test("replays the first persisted event for the same idempotency key", () => {
  const store = createMemoryStore();
  try {
    createSession(store);
    const original = store.appendContextEvent(appendInput("retry-1", { text: "hello" }));
    const replay = store.appendContextEvent(appendInput("retry-1", { text: "hello" }));
    assert.deepEqual(replay, original);

    const next = store.appendContextEvent(appendInput("retry-2", { text: "next" }));
    assert.equal(next.sequence, 2);
  } finally {
    store.close();
  }
});

test("rejects a reused idempotency key with different input", () => {
  const store = createMemoryStore();
  try {
    createSession(store);
    store.appendContextEvent(appendInput("same-key", { text: "first" }));
    assert.throws(
      () => store.appendContextEvent(appendInput("same-key", { text: "changed" })),
      IdempotencyConflictError,
    );
    assert.equal(store.appendContextEvent(appendInput("next-key", { text: "next" })).sequence, 2);
  } finally {
    store.close();
  }
});

test("rolls back sequence allocation and idempotency row when event insertion fails", () => {
  const store = createMemoryStore();
  try {
    createSession(store);
    store.appendContextEvent({ ...appendInput("first", { text: "first" }), eventId: "fixed-event" });
    assert.throws(
      () => store.appendContextEvent({ ...appendInput("failing", { text: "duplicate id" }), eventId: "fixed-event" }),
      /UNIQUE constraint failed/,
    );
    const next = store.appendContextEvent(appendInput("after-failure", { text: "next" }));
    assert.equal(next.sequence, 2);
  } finally {
    store.close();
  }
});

test("atomically persists Task state, event, and command response for replay", () => {
  const store = createMemoryStore();
  const database = (store as unknown as { database: Database.Database }).database;
  try {
    createSession(store);
    store.createTask({
      scope: "task.create",
      requestId: "atomic-task",
      sessionId: "session-1",
      taskId: "task-atomic",
    });

    const execute = () => store.executeTaskCommand({
      scope: "task.application:session-1",
      requestId: "atomic-command",
      request: { command: "requirement.submit" },
      sessionId: "session-1",
      taskId: "task-atomic",
      decide: ({ session, task }) => {
        assert.equal(session?.lastEventSequence, 0);
        assert.equal(task?.revision, 0);
        return {
          response: { ok: true, taskRevision: 1 },
          nextControlState: "active",
          event: {
            source: "user",
            eventType: "requirement.submitted",
            payload: { summary: "verified" },
          },
        };
      },
    });

    database.exec("CREATE TRIGGER fail_atomic_event BEFORE INSERT ON context_events BEGIN SELECT RAISE(ABORT, 'injected failure'); END;");
    assert.throws(execute, /injected failure/);
    database.exec("DROP TRIGGER fail_atomic_event;");

    const applied = execute();
    assert.equal(applied.replayed, false);
    assert.deepEqual(applied.response, { ok: true, taskRevision: 1 });
    assert.equal(applied.task?.controlState, "active");
    assert.equal(applied.task?.revision, 1);
    assert.equal(applied.event?.sequence, 1);

    const replay = execute();
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.response, applied.response);
    assert.equal(store.appendContextEvent(appendInput("atomic-after", { text: "next" })).sequence, 2);
  } finally {
    store.close();
  }
});

test("atomically persists a pending risk with Task state, event, and idempotency result", () => {
  const store = createMemoryStore();
  const database = (store as unknown as { database: Database.Database }).database;
  try {
    createSession(store);
    store.createTask({
      scope: "task.create",
      requestId: "create-risk-task",
      sessionId: "session-1",
      taskId: "task-risk",
      controlState: "active",
    });
    const execute = () => store.executeTaskCommand({
      scope: "task.application:session-1",
      requestId: "request-risk",
      request: { command: "risk.request", riskId: "risk-1" },
      sessionId: "session-1",
      taskId: "task-risk",
      decide: ({ task, pendingRisk }) => {
        assert.equal(task?.controlState, "active");
        assert.equal(pendingRisk, undefined);
        return {
          response: { ok: true, value: { controlState: "awaiting_user_decision" } },
          nextControlState: "awaiting_user_decision",
          createPendingRisk: {
            riskId: "risk-1",
            description: "Private risk details",
            requestedAt: "2026-12-11T00:00:00.000Z",
          },
          event: {
            source: "agent",
            eventType: "risk.requested",
            payload: { riskId: "risk-1", description: "Private risk details" },
          },
        };
      },
    });

    database.exec("CREATE TRIGGER fail_risk_event BEFORE INSERT ON context_events BEGIN SELECT RAISE(ABORT, 'injected risk failure'); END;");
    assert.throws(execute, /injected risk failure/);
    database.exec("DROP TRIGGER fail_risk_event;");
    assert.equal(database.prepare("SELECT control_state FROM tasks WHERE task_id = 'task-risk'").pluck().get(), "active");
    assert.equal(database.prepare("SELECT COUNT(*) FROM task_decisions").pluck().get(), 0);
    assert.equal(database.prepare("SELECT COUNT(*) FROM idempotency_requests WHERE request_id = 'request-risk'").pluck().get(), 0);
    assert.equal(database.prepare("SELECT last_event_sequence FROM sessions").pluck().get(), 0);

    const applied = execute();
    assert.equal(applied.task?.controlState, "awaiting_user_decision");
    assert.equal(applied.event?.sequence, 1);
    assert.equal(database.prepare("SELECT risk_id FROM task_decisions WHERE task_id = 'task-risk'").pluck().get(), "risk-1");
    assert.equal(database.prepare("SELECT description FROM task_decisions WHERE task_id = 'task-risk'").pluck().get(), "Private risk details");

    const replay = execute();
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.response, applied.response);
    assert.equal(database.prepare("SELECT COUNT(*) FROM context_events WHERE event_type = 'risk.requested'").pluck().get(), 1);

    const ended = store.executeTaskCommand({
      scope: "task.application:session-1",
      requestId: "end-with-risk-pending",
      request: { command: "task.end" },
      sessionId: "session-1",
      taskId: "task-risk",
      decide: ({ pendingRisk }) => {
        assert.equal(pendingRisk?.riskId, "risk-1");
        return {
          response: { ok: true, value: { controlState: "ended" } },
          nextControlState: "ended",
          removePendingRiskId: "risk-1",
          event: { source: "user", eventType: "task.ended", payload: {} },
        };
      },
    });
    assert.equal(ended.task?.controlState, "ended");
    assert.equal(database.prepare("SELECT COUNT(*) FROM task_decisions").pluck().get(), 0);
  } finally {
    store.close();
  }
});
