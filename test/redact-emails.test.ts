import assert from "node:assert/strict";
import { test } from "node:test";

import { aggregateRepoAttributionStats } from "../scripts/claude-attribution.ts";
import { redactCommit, redactFilters, resolveRedactEmails } from "../scripts/filters.ts";
import type { Commit } from "../scripts/types.ts";

function commit(authorName: string, authorEmail: string, body?: string) {
  const result: Commit = {
    authorEmail,
    authorName,
    date: "2026-05-20T10:00:00+00:00",
    hash: "0123456789abcdef",
    shortHash: "abc1234",
    subject: "Change",
  };

  if (body !== undefined) result.body = body;
  return result;
}

test("redactCommit drops the author email and bracketed addresses in the body", () => {
  const redacted = redactCommit(
    commit(
      "Ann",
      "ann@example.com",
      "Body text\nSigned-off-by: Ann <ann@example.com>\nCo-Authored-By: Claude Opus <noreply@anthropic.com>",
    ),
  );

  assert.equal(JSON.stringify(redacted).includes("@"), false);
  assert.equal(redacted.authorName, "Ann");
  assert.match(redacted.body ?? "", /Co-Authored-By: Claude Opus$/);
});

test("redactFilters drops the author filter", () => {
  const filters = redactFilters({
    allBranches: true,
    author: "ann@example.com",
    includeMergeCommits: false,
  });

  assert.deepEqual(filters, { allBranches: true, includeMergeCommits: false });
});

test("the CLI flag overrides the config key", () => {
  const config = { redactEmails: true, repositories: [] };

  assert.equal(resolveRedactEmails(undefined, config), true);
  assert.equal(resolveRedactEmails(false, config), false);
  assert.equal(resolveRedactEmails(undefined, { repositories: [] }), false);
  assert.equal(resolveRedactEmails(true, { repositories: [] }), true);
});

test("the default of the script applies only when the flag and the config are unset", () => {
  assert.equal(resolveRedactEmails(undefined, { repositories: [] }, true), true);
  assert.equal(resolveRedactEmails(false, { repositories: [] }, true), false);
  assert.equal(resolveRedactEmails(undefined, { redactEmails: false, repositories: [] }, true), false);
});

test("attribution stats keep authors with the same name apart", () => {
  const commits = [
    commit("Sam", "sam@one.example"),
    commit("Sam", "sam@two.example"),
    commit("Sam", "sam@two.example"),
  ];

  const withEmails = aggregateRepoAttributionStats(commits);

  assert.deepEqual(
    withEmails.byAuthor.map((stat) => [stat.author, stat.total]),
    [
      ["Sam <sam@two.example>", 2],
      ["Sam <sam@one.example>", 1],
    ],
  );

  const redacted = aggregateRepoAttributionStats(commits, {
    redactEmails: true,
  });

  assert.deepEqual(
    redacted.byAuthor.map((stat) => [stat.author, stat.total]),
    [
      ["Sam", 2],
      ["Sam", 1],
    ],
  );
  assert.equal(JSON.stringify(redacted).includes("@"), false);
});
