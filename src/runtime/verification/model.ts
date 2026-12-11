export const VERIFICATION_STATUSES = [
  "passed",
  "failed",
  "not_run",
  "inconclusive",
] as const;

export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export type VerificationExecutionState = "executed" | "not_run";

export interface VerificationEvidence {
  evidenceId: string;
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
  createdAt: string;
}

export type EvidenceFreshness = "current" | "stale";

export interface VerificationEvidenceWithFreshness extends VerificationEvidence {
  freshness: EvidenceFreshness;
  staleReasons: Array<"requirement_revision_changed" | "workspace_revision_changed">;
}
