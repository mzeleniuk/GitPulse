import assert from "node:assert/strict";
import { test } from "node:test";

import {
  aggregateRepoAttributionStats,
  aggregateTotalAttributionStats,
  parseClaudeAttribution,
} from "../scripts/claude-attribution.ts";
import { CLAUDE_TRAILER, makeCommit } from "./helpers/fixtures.ts";

test("no body means no attribution", () => {
  assert.equal(parseClaudeAttribution(undefined), null);
  assert.equal(parseClaudeAttribution(""), null);
  assert.equal(parseClaudeAttribution("   \n  "), null);
});

test("a body without a trailer has no attribution", () => {
  assert.equal(parseClaudeAttribution("Fix the parser\n\nDetails."), null);
});

test("one Claude trailer gives the model name", () => {
  assert.deepEqual(parseClaudeAttribution(`Details.\n\n${CLAUDE_TRAILER}`), {
    model: "Claude Opus 4.5",
  });
});

test("the model name keeps text in parentheses", () => {
  assert.deepEqual(parseClaudeAttribution("Co-Authored-By: Claude Opus 4.5 (1M context) <noreply@anthropic.com>"), {
    model: "Claude Opus 4.5 (1M context)",
  });
});

test("the trailer key is case insensitive", () => {
  assert.deepEqual(parseClaudeAttribution("co-authored-by: Claude Sonnet 4.5 <noreply@anthropic.com>"), {
    model: "Claude Sonnet 4.5",
  });

  assert.deepEqual(parseClaudeAttribution("CO-AUTHORED-BY: Claude Haiku <noreply@anthropic.com>"), {
    model: "Claude Haiku",
  });
});

test("a trailer for another email is not attribution", () => {
  assert.equal(parseClaudeAttribution("Co-Authored-By: Ann <ann@example.com>"), null);
  assert.equal(parseClaudeAttribution("Co-Authored-By: Claude <noreply@anthropic.example.com>"), null);
});

test("a Claude trailer after other trailers is found", () => {
  const body = ["Signed-off-by: Ann <ann@example.com>", "Co-Authored-By: Bob <bob@example.com>", CLAUDE_TRAILER].join(
    "\n",
  );

  assert.deepEqual(parseClaudeAttribution(body), { model: "Claude Opus 4.5" });
});

test("a trailer with trailing spaces still matches", () => {
  assert.deepEqual(parseClaudeAttribution("Co-Authored-By: Claude Opus  <noreply@anthropic.com>  "), {
    model: "Claude Opus",
  });
});

test("zero commits give zero totals and empty lists", () => {
  assert.deepEqual(aggregateRepoAttributionStats([]), {
    attributedCommits: 0,
    attributionRate: 0,
    byAuthor: [],
    byModel: [],
    totalCommits: 0,
  });
});

test("commits without a trailer count toward the total only", () => {
  const stats = aggregateRepoAttributionStats([makeCommit({ body: "Plain body" }), makeCommit()]);

  assert.equal(stats.totalCommits, 2);
  assert.equal(stats.attributedCommits, 0);
  assert.equal(stats.attributionRate, 0);
  assert.deepEqual(stats.byModel, []);
  assert.deepEqual(stats.byAuthor, [
    {
      attributed: 0,
      author: "Ann <ann@example.com>",
      percent: 0,
      total: 2,
    },
  ]);
});

test("mixed models are counted per model and share one total", () => {
  const stats = aggregateRepoAttributionStats([
    makeCommit({ body: CLAUDE_TRAILER }),
    makeCommit({ body: CLAUDE_TRAILER }),
    makeCommit({
      body: "Co-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>",
    }),
    makeCommit(),
  ]);

  assert.equal(stats.totalCommits, 4);
  assert.equal(stats.attributedCommits, 3);
  assert.equal(stats.attributionRate, 75);

  assert.deepEqual(stats.byModel, [
    { count: 2, model: "Claude Opus 4.5", percentOfTotal: 50 },
    { count: 1, model: "Claude Sonnet 4.5", percentOfTotal: 25 },
  ]);
});

test("percentages round to one decimal place", () => {
  const stats = aggregateRepoAttributionStats([makeCommit({ body: CLAUDE_TRAILER }), makeCommit(), makeCommit()]);

  assert.equal(stats.attributionRate, 33.3);
  assert.equal(stats.byModel[0]?.percentOfTotal, 33.3);
  assert.equal(stats.byAuthor[0]?.percent, 33.3);
});

test("models with the same count are sorted by name", () => {
  const stats = aggregateRepoAttributionStats([
    makeCommit({
      body: "Co-Authored-By: Claude Sonnet <noreply@anthropic.com>",
    }),
    makeCommit({
      body: "Co-Authored-By: Claude Haiku <noreply@anthropic.com>",
    }),
    makeCommit({ body: "Co-Authored-By: Claude Opus <noreply@anthropic.com>" }),
  ]);

  assert.deepEqual(
    stats.byModel.map((stat) => stat.model),
    ["Claude Haiku", "Claude Opus", "Claude Sonnet"],
  );
});

test("authors are sorted by total, then by name and email", () => {
  const stats = aggregateRepoAttributionStats([
    makeCommit({ authorEmail: "zed@example.com", authorName: "Zed" }),
    makeCommit({ authorEmail: "bob@example.com", authorName: "Bob" }),
    makeCommit({ authorEmail: "ann@example.com", authorName: "Ann" }),
    makeCommit({ authorEmail: "cy@example.com", authorName: "Cy" }),
    makeCommit({ authorEmail: "cy@example.com", authorName: "Cy" }),
  ]);

  assert.deepEqual(
    stats.byAuthor.map((stat) => [stat.author, stat.total]),
    [
      ["Cy <cy@example.com>", 2],
      ["Ann <ann@example.com>", 1],
      ["Bob <bob@example.com>", 1],
      ["Zed <zed@example.com>", 1],
    ],
  );
});

test("each author has their own attributed count and rate", () => {
  const stats = aggregateRepoAttributionStats([
    makeCommit({ body: CLAUDE_TRAILER }),
    makeCommit(),
    makeCommit({
      authorEmail: "bob@example.com",
      authorName: "Bob",
      body: CLAUDE_TRAILER,
    }),
  ]);

  assert.deepEqual(stats.byAuthor, [
    {
      attributed: 1,
      author: "Ann <ann@example.com>",
      percent: 50,
      total: 2,
    },
    {
      attributed: 1,
      author: "Bob <bob@example.com>",
      percent: 100,
      total: 1,
    },
  ]);
});

test("a commit without an email is grouped by name with an empty address", () => {
  const { authorEmail: _authorEmail, ...commit } = makeCommit();
  const stats = aggregateRepoAttributionStats([commit]);

  assert.equal(stats.byAuthor[0]?.author, "Ann <>");
});

test("totals count the commits of every repository", () => {
  const stats = aggregateTotalAttributionStats([
    [makeCommit({ body: CLAUDE_TRAILER, hash: "a1" }), makeCommit({ hash: "a2" })],
    [
      makeCommit({
        authorEmail: "bob@example.com",
        authorName: "Bob",
        body: "Co-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>",
        hash: "b1",
      }),
    ],
  ]);

  assert.equal(stats.totalCommits, 3);
  assert.equal(stats.attributedCommits, 2);
  assert.equal(stats.attributionRate, 66.7);

  assert.deepEqual(stats.byModel, [
    { count: 1, model: "Claude Opus 4.5", percentOfTotal: 33.3 },
    { count: 1, model: "Claude Sonnet 4.5", percentOfTotal: 33.3 },
  ]);

  assert.deepEqual(
    stats.byAuthor.map((stat) => [stat.author, stat.attributed, stat.total]),
    [
      ["Ann <ann@example.com>", 1, 2],
      ["Bob <bob@example.com>", 1, 1],
    ],
  );
});

test("totals count a commit once when two repositories contain it", () => {
  const shared = makeCommit({ body: CLAUDE_TRAILER, hash: "shared" });

  const stats = aggregateTotalAttributionStats([
    [shared, makeCommit({ hash: "a1" })],
    [{ ...shared }, makeCommit({ hash: "b1" })],
  ]);

  assert.equal(stats.totalCommits, 3);
  assert.equal(stats.attributedCommits, 1);
  assert.equal(stats.byModel[0]?.count, 1);
});

test("totals without repositories or commits are zero", () => {
  const empty = {
    attributedCommits: 0,
    attributionRate: 0,
    byAuthor: [],
    byModel: [],
    totalCommits: 0,
  };

  assert.deepEqual(aggregateTotalAttributionStats([]), empty);
  assert.deepEqual(aggregateTotalAttributionStats([[], []]), empty);
});

test("totals keep authors with the same name apart before redaction", () => {
  const commits = [
    [makeCommit({ authorEmail: "ann@one.example", hash: "a1" })],
    [makeCommit({ authorEmail: "ann@two.example", hash: "b1" })],
  ];

  assert.deepEqual(
    aggregateTotalAttributionStats(commits, { redactEmails: true }).byAuthor.map((stat) => [stat.author, stat.total]),
    [
      ["Ann", 1],
      ["Ann", 1],
    ],
  );
});
