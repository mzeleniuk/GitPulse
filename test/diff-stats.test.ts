import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";

import {
  commitsDiffStats,
  FIELD_SEP,
  formatDiffStats,
  parseGitLog,
  parseNumstat,
  readCommits,
  RECORD_SEP,
  STATS_SEP,
  sumDiffStats,
} from "../scripts/git.ts";
import { toMarkdown } from "../scripts/weekly-git-activity.ts";
import type { Payload, RepoResult } from "../scripts/types.ts";
import { makeCommit } from "./helpers/fixtures.ts";
import { commit, initRepo, runGit } from "./helpers/git-repo.ts";

const WIDE_RANGE = {
  since: new Date("2026-05-01T00:00:00Z"),
  until: new Date("2027-01-01T00:00:00Z"),
};

const BASE_OPTIONS = {
  ...WIDE_RANGE,
  allBranches: false,
  includeBodies: false,
  includeMergeCommits: false,
  maxCommits: 100,
};

function write(repo: string, name: string, content: string | Buffer): void {
  writeFileSync(path.join(repo, name), content);
  runGit(repo, ["add", name]);
}

function statsRecord(options: { body?: string; hash: string; numstat?: string }): string {
  const fields = [
    options.hash,
    options.hash.slice(0, 7),
    "Ann",
    "ann@example.com",
    "2026-05-20T10:00:00+00:00",
    "Change",
  ];

  if (options.body !== undefined) fields.push(options.body);

  return `${RECORD_SEP}${fields.join(FIELD_SEP)}${STATS_SEP}\n${options.numstat ?? ""}\n`;
}

describe("parseNumstat", () => {
  test("sums the lines and counts every file", () => {
    assert.deepEqual(parseNumstat("3\t1\tsrc/a.ts\n10\t0\tsrc/b.ts\n"), {
      deletions: 1,
      filesChanged: 2,
      insertions: 13,
    });
  });

  test("counts a binary file as a file with zero lines", () => {
    assert.deepEqual(parseNumstat("-\t-\timage.png\n2\t2\tREADME.md\n"), {
      deletions: 2,
      filesChanged: 2,
      insertions: 2,
    });
  });

  test("counts a renamed file once", () => {
    assert.deepEqual(parseNumstat("0\t0\tsrc/{old.ts => new.ts}\n"), {
      deletions: 0,
      filesChanged: 1,
      insertions: 0,
    });
  });

  test("returns zeros for empty text and ignores lines that are not numstat", () => {
    const zero = { deletions: 0, filesChanged: 0, insertions: 0 };

    assert.deepEqual(parseNumstat(""), zero);
    assert.deepEqual(parseNumstat("\n\nnot a stat line\n"), zero);
  });
});

describe("parseGitLog with statistics", () => {
  const HASH_A = "a".repeat(40);
  const HASH_B = "b".repeat(40);
  const HASH_C = "c".repeat(40);

  test("reads the numstat lines that follow each record", () => {
    const output =
      statsRecord({ hash: HASH_A, numstat: "3\t1\ta.ts\n2\t0\tb.ts" }) +
      statsRecord({ hash: HASH_B, numstat: "-\t-\tlogo.png" });

    const commits = parseGitLog(output, false, true);

    assert.deepEqual(
      commits.map(({ deletions, filesChanged, hash, insertions }) => ({ deletions, filesChanged, hash, insertions })),
      [
        { deletions: 1, filesChanged: 2, hash: HASH_A, insertions: 5 },
        { deletions: 0, filesChanged: 1, hash: HASH_B, insertions: 0 },
      ],
    );
  });

  test("a commit without a diff has zero files", () => {
    const [empty, next] = parseGitLog(
      statsRecord({ hash: HASH_A }) + statsRecord({ hash: HASH_B, numstat: "1\t0\tf" }),
      false,
      true,
    );

    assert.equal(empty?.filesChanged, 0);
    assert.equal(next?.filesChanged, 1);
  });

  test("a body with blank lines stays in the body and out of the statistics", () => {
    const body = "First paragraph\n\n1\t2\tnot-a-file\n\nSecond paragraph";
    const output = statsRecord({ body, hash: HASH_A, numstat: "4\t0\ta.ts" }) + statsRecord({ hash: HASH_C });
    const [first, second] = parseGitLog(output, true, true);

    assert.equal(first?.body, body);
    assert.equal(first?.insertions, 4);
    assert.equal(first?.filesChanged, 1);
    assert.equal(second?.hash, HASH_C);
  });

  test("returns no commits for empty output", () => {
    assert.deepEqual(parseGitLog("", true, true), []);
  });

  test("leaves the fields out without the flag", () => {
    const [entry] = parseGitLog(
      `${HASH_A}${FIELD_SEP}aaaaaaa${FIELD_SEP}Ann${FIELD_SEP}a@b.c${FIELD_SEP}d${FIELD_SEP}s${RECORD_SEP}`,
      false,
    );

    assert.equal(entry?.filesChanged, undefined);
  });
});

describe("totals and formatting", () => {
  test("sumDiffStats adds the three counts", () => {
    assert.deepEqual(
      sumDiffStats([
        { deletions: 1, filesChanged: 2, insertions: 3 },
        { deletions: 4, filesChanged: 5, insertions: 6 },
      ]),
      { deletions: 5, filesChanged: 7, insertions: 9 },
    );
  });

  test("commitsDiffStats ignores commits without statistics", () => {
    assert.deepEqual(commitsDiffStats([makeCommit({ deletions: 2, filesChanged: 1, insertions: 7 }), makeCommit()]), {
      deletions: 2,
      filesChanged: 1,
      insertions: 7,
    });
  });

  test("formatDiffStats uses the singular for one file", () => {
    assert.equal(formatDiffStats({ deletions: 30, filesChanged: 4, insertions: 120 }), "+120 -30, 4 files");
    assert.equal(formatDiffStats({ deletions: 0, filesChanged: 1, insertions: 2 }), "+2 -0, 1 file");
  });
});

describe("readCommits with statistics", () => {
  let repo: string;
  let base: string;

  before(() => {
    repo = initRepo();

    write(repo, "base.txt", "one\ntwo\nthree\nfour\n");
    base = commit(repo, "Base", { date: "2026-04-01T10:00:00+00:00" });

    write(repo, "a.txt", "1\n2\n3\n");
    commit(repo, "Add a", { date: "2026-05-02T10:00:00+00:00" });

    write(repo, "b.txt", "x\ny\n");
    write(repo, "base.txt", "one\nthree\nfour\n");
    commit(repo, "Add b, trim base", { date: "2026-05-03T10:00:00+00:00" });

    write(repo, "logo.bin", Buffer.from([0, 1, 2, 0, 255, 0, 3]));
    commit(repo, "Add binary", { date: "2026-05-04T10:00:00+00:00" });

    commit(repo, "Empty", { date: "2026-05-05T10:00:00+00:00" });
  });

  test("each commit has its own counts", async () => {
    const { commits } = await readCommits({ ...BASE_OPTIONS, includeStats: true, repoPath: repo });

    assert.deepEqual(
      commits.map(({ deletions, filesChanged, insertions, subject }) => ({
        deletions,
        filesChanged,
        insertions,
        subject,
      })),
      [
        { deletions: 0, filesChanged: 1, insertions: 3, subject: "Add a" },
        { deletions: 1, filesChanged: 2, insertions: 2, subject: "Add b, trim base" },
        { deletions: 0, filesChanged: 1, insertions: 0, subject: "Add binary" },
        { deletions: 0, filesChanged: 0, insertions: 0, subject: "Empty" },
      ],
    );
  });

  test("the totals match git diff --shortstat for a history without overlapping edits", async () => {
    const { commits } = await readCommits({ ...BASE_OPTIONS, includeStats: true, repoPath: repo });
    const totals = commitsDiffStats(commits);
    const shortstat = runGit(repo, ["diff", "--shortstat", `${base}..HEAD`]);

    assert.match(shortstat, /4 files changed, 5 insertions\(\+\), 1 deletion\(-\)/);
    assert.deepEqual(totals, { deletions: 1, filesChanged: 4, insertions: 5 });
  });

  test("bodies and statistics work together", async () => {
    const { commits } = await readCommits({ ...BASE_OPTIONS, includeBodies: true, includeStats: true, repoPath: repo });

    assert.equal(commits.length, 4);
    assert.equal(commits[0]?.insertions, 3);
  });

  test("a merge commit has zero files", async () => {
    const merged = initRepo();

    write(merged, "base.txt", "base\n");
    commit(merged, "Base", { date: "2026-05-01T10:00:00+00:00" });
    runGit(merged, ["switch", "--quiet", "-c", "feature"]);
    write(merged, "feature.txt", "f\n");
    commit(merged, "Feature", { date: "2026-05-02T10:00:00+00:00" });
    runGit(merged, ["switch", "--quiet", "main"]);
    runGit(merged, ["merge", "--quiet", "--no-ff", "-m", "Merge feature", "feature"], {
      date: "2026-05-03T10:00:00+00:00",
    });

    const { commits } = await readCommits({
      ...BASE_OPTIONS,
      includeMergeCommits: true,
      includeStats: true,
      repoPath: merged,
    });

    const mergeCommit = commits.find((entry) => entry.subject === "Merge feature");

    assert.equal(mergeCommit?.filesChanged, 0);
    assert.equal(commits.find((entry) => entry.subject === "Feature")?.filesChanged, 1);
  });

  test("the commits have no counts without the option", async () => {
    const { commits } = await readCommits({ ...BASE_OPTIONS, repoPath: repo });
    assert.ok(commits.every((entry) => entry.filesChanged === undefined));
  });
});

describe("weekly Markdown with statistics", () => {
  const SINCE = new Date(2026, 4, 20, 0, 0, 0);
  const UNTIL = new Date(2026, 4, 27, 12, 30, 5);

  function statsPayload(): Payload {
    const commits = [
      makeCommit({ deletions: 30, filesChanged: 4, insertions: 120, subject: "Big change" }),
      makeCommit({ deletions: 0, filesChanged: 1, insertions: 2, subject: "Small change" }),
    ];

    const repo: RepoResult = {
      commitCount: 2,
      commits,
      name: "app",
      path: "/srv/app",
      stats: commitsDiffStats(commits),
    };

    return {
      filters: { allBranches: true, includeMergeCommits: false },
      generatedAt: "2026-05-27T12:30:05.000Z",
      range: { since: SINCE.toISOString(), until: UNTIL.toISOString() },
      repositories: [repo],
      totals: { commits: 2, repositories: 1, stats: commitsDiffStats(commits) },
    };
  }

  test("each commit line ends with its counts and the repository has a totals line", () => {
    const markdown = toMarkdown(statsPayload(), null);

    assert.ok(markdown.includes("Big change (Ann, +120 -30, 4 files)"));
    assert.ok(markdown.includes("Small change (Ann, +2 -0, 1 file)"));
    assert.equal(markdown.split("\nDiff: +122 -30, 5 files\n").length, 3);
    assert.ok(markdown.includes(" | +122 -30, 5 files |"));
  });

  test("a report without statistics has no counts", () => {
    const plain: Payload = {
      ...statsPayload(),
      repositories: [{ commitCount: 1, commits: [makeCommit({ subject: "Plain" })], name: "app", path: "/srv/app" }],
      totals: { commits: 1, repositories: 1 },
    };

    const markdown = toMarkdown(plain, null);

    assert.ok(!markdown.includes("Diff:"));
    assert.ok(!markdown.includes("files)"));
    assert.ok(!markdown.includes("| Diff"));
  });
});
