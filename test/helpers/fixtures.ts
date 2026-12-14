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

export const CLAUDE_TRAILER = "Co-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>";
