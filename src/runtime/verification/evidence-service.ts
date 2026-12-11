import { randomUUID } from "node:crypto";
import { SqliteEventStore } from "../infrastructure/sqlite/index.ts";
import type { VerificationEvidence } from "./model.ts";
import type { VerificationEvidenceWithFreshness } from "./model.ts";
import {
  parseCreateVerificationEvidenceInput,
  parseListVerificationEvidenceInput,
  validateStoredEvidence,
} from "./schema.ts";

export interface VerificationEvidenceServiceOptions {
  now?: () => string;
  createEvidenceId?: () => string;
}

export class VerificationEvidenceService {
  private readonly now: () => string;
  private readonly createEvidenceId: () => string;

  constructor(
    private readonly store: SqliteEventStore,
    options: VerificationEvidenceServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.createEvidenceId = options.createEvidenceId ?? randomUUID;
  }

  create(input: unknown): VerificationEvidence {
    const parsed = parseCreateVerificationEvidenceInput(input);
    const evidence = validateStoredEvidence({
      ...parsed,
      evidenceId: this.createEvidenceId(),
      createdAt: this.now(),
    });
    this.store.createVerificationEvidence(evidence);
    return evidence;
  }

  list(input: unknown): VerificationEvidenceWithFreshness[] {
    const query = parseListVerificationEvidenceInput(input);
    return this.store.listVerificationEvidence(query.sessionId, query.taskId).map((evidence) => {
      const staleReasons: VerificationEvidenceWithFreshness["staleReasons"] = [];
      if (evidence.requirementRevisionId !== query.currentRequirementRevisionId) {
        staleReasons.push("requirement_revision_changed");
      }
      if (evidence.workspaceRevision !== query.currentWorkspaceRevision) {
        staleReasons.push("workspace_revision_changed");
      }
      return {
        ...evidence,
        freshness: staleReasons.length === 0 ? "current" : "stale",
        staleReasons,
      };
    });
  }
}
