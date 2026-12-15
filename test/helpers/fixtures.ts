import type { Commit } from "../../scripts/types.ts";

export function makeCommit(overrides: Partial<Commit> = {}): Commit {
  return {
    authorEmail: "ann@example.com",
    authorName: "Ann",
    date: "2026-05-20T10:00:00+00:00",
    hash: "0123456789abcdef0123456789abcdef01234567",
    shortHash: "0123456",
    subject: "Change",
    ...overrides,
  };
}

// The value of a Co-Authored-By line.
export const CLAUDE_CO_AUTHOR = "Claude Opus 4.5 <noreply@anthropic.com>";

// A commit body with one Co-Authored-By line for each value.
export function coAuthored(...values: string[]): string {
  return values.map((value) => `Co-Authored-By: ${value}`).join("\n");
}
