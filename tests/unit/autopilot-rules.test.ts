import { describe, expect, it } from "vitest";

import {
  AUTOPILOT_MAX_RESUMES,
  nextAutopilotAction,
  retryDelayMs
} from "../../packages/app/src/autopilot";

const HOUR = 3_600_000;
const now = new Date("2026-12-11T10:00:00Z");
const run = (extra: Partial<Parameters<typeof nextAutopilotAction>[0]> = {}) => ({
  status: "failed" as const,
  revisions: 0,
  resumeAttempts: 0,
  nextRetryAt: null,
  errorMessage: "provider down",
  ...extra
});

describe("autopilot rules (ADR-058)", () => {
  it("backs off exponentially: 1 h, 2 h, 4 h", () => {
    expect([0, 1, 2].map(retryDelayMs)).toEqual([HOUR, 2 * HOUR, 4 * HOUR]);
  });

  it("revises an article that failed the checks until the limit, then discards it", () => {
    expect(nextAutopilotAction(run({ status: "needs_review", revisions: 1 }), now, 2)).toEqual({
      kind: "revise"
    });
    expect(nextAutopilotAction(run({ status: "needs_review", revisions: 2 }), now, 2)).toEqual({
      kind: "discard",
      reason: "The article still failed the checks after 2 automatic revisions"
    });
    expect(nextAutopilotAction(run({ status: "needs_review" }), now, 0)).toMatchObject({
      kind: "discard"
    });
  });

  it("resumes a failed or interrupted run when due, waits before", () => {
    expect(nextAutopilotAction(run({ status: "interrupted" }), now, 2)).toEqual({ kind: "resume" });
    const later = new Date(now.getTime() + HOUR).toISOString();
    expect(nextAutopilotAction(run({ nextRetryAt: later }), now, 2)).toEqual({
      kind: "wait",
      until: later
    });
    expect(
      nextAutopilotAction(run({ nextRetryAt: new Date(now.getTime() - 1).toISOString() }), now, 2)
    ).toEqual({ kind: "resume" });
  });

  it("discards a run after the maximum number of resumes, with the last error", () => {
    expect(nextAutopilotAction(run({ resumeAttempts: AUTOPILOT_MAX_RESUMES }), now, 2)).toEqual({
      kind: "discard",
      reason: "The run still failed after 3 automatic resumes: provider down"
    });
  });
});
