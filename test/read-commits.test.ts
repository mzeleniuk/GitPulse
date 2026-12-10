import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";

import {
  normalizeAuthorFilter,
  readCommits,
  resolveCliAuthor,
} from "../scripts/git-activity";
import { Commit } from "../scripts/types";
import {
  commit,
  type Identity,
  initRepo,
  merge,
  runGit,
} from "./helpers/git-repo";

const WIDE_RANGE = {
  since: new Date("2026-01-01T00:00:00Z"),
  until: new Date("2027-01-01T00:00:00Z"),
};

const BASE_OPTIONS = {
  ...WIDE_RANGE,
  allBranches: false,
  includeBodies: false,
  includeMergeCommits: false,
  maxCommits: 100,
};

function subjects(commits: Commit[]): string[] {
  return commits.map((entry) => entry.subject);
}

const JOHN: Identity = {
  email: "john+git@example.com",
  name: "John (Work)",
};
const JANE: Identity = { email: "jane@example.com", name: "Jane" };
const LOOKALIKE_PLUS: Identity = {
  email: "johngit@example.com",
  name: "John Other",
};
const LOOKALIKE_DOT: Identity = {
  email: "john+git@exampleXcom",
  name: "Mallory",
};

describe("author filters", () => {
  let repo: string;
  let johnHash: string;

  before(() => {
    repo = initRepo();

    johnHash = commit(repo, "Add parser", {
      date: "2026-05-01T10:00:00+00:00",
      identity: JOHN,
    });

    commit(repo, "Fix bug\n\nFirst paragraph\n\nSecond paragraph", {
      date: "2026-05-02T10:00:00+00:00",
      identity: JANE,
    });

    commit(repo, "Plus look-alike", {
      date: "2026-05-03T10:00:00+00:00",
      identity: LOOKALIKE_PLUS,
    });

    commit(repo, "Dot look-alike", {
      date: "2026-05-04T10:00:00+00:00",
      identity: LOOKALIKE_DOT,
    });
  });

  function read(author?: string) {
    return readCommits({
      ...BASE_OPTIONS,
      repoPath: repo,
      ...(author !== undefined ? { author } : {}),
    });
  }

  test("without a filter every commit is listed, oldest first", async () => {
    const { commits, truncated } = await read();

    assert.deepEqual(subjects(commits), [
      "Add parser",
      "Fix bug",
      "Plus look-alike",
      "Dot look-alike",
    ]);
    assert.equal(truncated, false);
  });

  test("every field is read from the log", async () => {
    const [first] = (await read()).commits;

    assert.ok(first);

    // Git prints UTC as Z or as +00:00 depending on the version, so compare
    // the instant instead of the text.
    assert.equal(Date.parse(first.date), Date.parse("2026-05-01T10:00:00Z"));

    assert.deepEqual(
      { ...first, date: "" },
      {
        authorEmail: "john+git@example.com",
        authorName: "John (Work)",
        date: "",
        hash: johnHash,
        shortHash: johnHash.slice(0, 7),
        subject: "Add parser",
      },
    );
  });

  test("a regex with | matches either author", async () => {
    const { commits } = await read("jane@example.com|Mallory");
    assert.deepEqual(subjects(commits), ["Fix bug", "Dot look-alike"]);
  });

  test("the match ignores case in the name and the email", async () => {
    assert.deepEqual(subjects((await read("JANE@EXAMPLE.COM")).commits), [
      "Fix bug",
    ]);

    assert.deepEqual(subjects((await read("jane")).commits), ["Fix bug"]);
  });

  test("a config author with ( ) + and . matches that author only", async () => {
    const author = normalizeAuthorFilter([
      "John (Work) <john+git@example.com>",
    ]);

    assert.ok(author);
    assert.deepEqual(subjects((await read(author)).commits), ["Add parser"]);
  });

  test("a config author list matches each entry literally", async () => {
    const author = normalizeAuthorFilter([
      "john+git@example.com",
      "jane@example.com",
    ]);

    assert.ok(author);
    assert.deepEqual(subjects((await read(author)).commits), [
      "Add parser",
      "Fix bug",
    ]);
  });

  test("repeated --author values match literally", async () => {
    const author = resolveCliAuthor(["john+git@example.com", "Jane"]);

    assert.ok(author);
    assert.deepEqual(subjects((await read(author)).commits), [
      "Add parser",
      "Fix bug",
    ]);
  });

  test("an unescaped + is a regex operator, so it misses the literal address", async () => {
    // This is why a single --author value is documented as a regex.
    assert.deepEqual(subjects((await read("john+git@example.com")).commits), [
      "Plus look-alike",
    ]);
  });

  test("a blank author filter is ignored", async () => {
    assert.equal((await read("   ")).commits.length, 4);
  });

  test("a filter that matches nobody returns nothing", async () => {
    const { commits, truncated } = await read("nobody@example.com");

    assert.deepEqual(commits, []);
    assert.equal(truncated, false);
  });

  test("bodies keep blank lines when requested", async () => {
    const { commits } = await readCommits({
      ...BASE_OPTIONS,
      author: "jane",
      includeBodies: true,
      repoPath: repo,
    });

    assert.equal(commits[0]?.body, "First paragraph\n\nSecond paragraph");
  });

  test("bodies are left out when not requested", async () => {
    const { commits } = await read("jane");
    assert.equal(commits[0] !== undefined && "body" in commits[0], false);
  });

  test("a commit without a body has no body when bodies are requested", async () => {
    const { commits } = await readCommits({
      ...BASE_OPTIONS,
      author: "Mallory",
      includeBodies: true,
      repoPath: repo,
    });

    assert.equal(commits.length, 1);
    assert.equal("body" in (commits[0] ?? {}), false);
  });

  test("since and until limit the committer date", async () => {
    const { commits } = await readCommits({
      ...BASE_OPTIONS,
      since: new Date("2026-05-02T00:00:00Z"),
      until: new Date("2026-05-04T00:00:00Z"),
      repoPath: repo,
    });

    assert.deepEqual(subjects(commits), ["Fix bug", "Plus look-alike"]);
  });

  test("a range with no commits returns nothing", async () => {
    const { commits } = await readCommits({
      ...BASE_OPTIONS,
      since: new Date("2025-01-01T00:00:00Z"),
      until: new Date("2025-02-01T00:00:00Z"),
      repoPath: repo,
    });

    assert.deepEqual(commits, []);
  });
});

describe("merges and branches", () => {
  let repo: string;

  before(() => {
    repo = initRepo();

    commit(repo, "Base work", { date: "2026-05-01T10:00:00+00:00" });

    runGit(repo, ["switch", "--quiet", "--create", "feature"]);
    commit(repo, "Feature work", { date: "2026-05-02T10:00:00+00:00" });

    runGit(repo, ["switch", "--quiet", "main"]);
    commit(repo, "Main work", { date: "2026-05-03T10:00:00+00:00" });
    merge(repo, "feature", "Merge feature", {
      date: "2026-05-04T10:00:00+00:00",
    });

    runGit(repo, ["switch", "--quiet", "--create", "side"]);
    commit(repo, "Side work", { date: "2026-05-05T10:00:00+00:00" });

    runGit(repo, ["switch", "--quiet", "--create", "scratch", "main"]);
    const remoteOnly = commit(repo, "Remote only work", {
      date: "2026-05-06T10:00:00+00:00",
    });

    runGit(repo, ["switch", "--quiet", "main"]);
    runGit(repo, ["branch", "--quiet", "-D", "scratch"]);
    runGit(repo, ["update-ref", "refs/remotes/origin/remote-only", remoteOnly]);
  });

  function read(options: {
    allBranches: boolean;
    includeMergeCommits: boolean;
  }) {
    return readCommits({ ...BASE_OPTIONS, ...options, repoPath: repo });
  }

  test("the current branch without merges lists its own history", async () => {
    const { commits } = await read({
      allBranches: false,
      includeMergeCommits: false,
    });

    assert.deepEqual(subjects(commits), [
      "Base work",
      "Feature work",
      "Main work",
    ]);
  });

  test("the current branch with merges includes the merge commit", async () => {
    const { commits } = await read({
      allBranches: false,
      includeMergeCommits: true,
    });

    assert.deepEqual(subjects(commits), [
      "Base work",
      "Feature work",
      "Main work",
      "Merge feature",
    ]);
  });

  test("all branches adds local and remote tracking branches", async () => {
    const { commits } = await read({
      allBranches: true,
      includeMergeCommits: false,
    });

    assert.deepEqual(subjects(commits), [
      "Base work",
      "Feature work",
      "Main work",
      "Side work",
      "Remote only work",
    ]);
  });

  test("all branches with merges adds the merge commit as well", async () => {
    const { commits } = await read({
      allBranches: true,
      includeMergeCommits: true,
    });

    assert.deepEqual(subjects(commits), [
      "Base work",
      "Feature work",
      "Main work",
      "Merge feature",
      "Side work",
      "Remote only work",
    ]);
  });
});

test("a stash entry is not listed when merges and all branches are on", async () => {
  const repo = initRepo();
  const date = "2026-05-01T10:00:00+00:00";

  writeFileSync(path.join(repo, "notes.txt"), "one\n");
  runGit(repo, ["add", "notes.txt"]);
  runGit(repo, ["commit", "--quiet", "-m", "Add notes"], { date });

  writeFileSync(path.join(repo, "notes.txt"), "two\n");
  runGit(repo, ["stash", "push", "--quiet"], { date });

  // The test only means something if Git really has a stash commit.
  assert.match(runGit(repo, ["log", "--all", "--format=%s"]), /^WIP on main/m);

  const { commits } = await readCommits({
    ...BASE_OPTIONS,
    allBranches: true,
    includeMergeCommits: true,
    repoPath: repo,
  });

  assert.deepEqual(subjects(commits), ["Add notes"]);
});

describe("--max", () => {
  let repo: string;

  before(() => {
    repo = initRepo();

    for (let day = 1; day <= 5; day += 1) {
      commit(repo, `Commit ${day}`, {
        date: `2026-05-0${day}T10:00:00+00:00`,
      });
    }
  });

  function read(maxCommits: number) {
    return readCommits({ ...BASE_OPTIONS, maxCommits, repoPath: repo });
  }

  test("more commits than the limit keeps the newest and flags the cut", async () => {
    const { commits, truncated } = await read(2);

    assert.deepEqual(subjects(commits), ["Commit 4", "Commit 5"]);
    assert.equal(truncated, true);
  });

  test("exactly the limit is not truncated", async () => {
    const { commits, truncated } = await read(5);

    assert.equal(commits.length, 5);
    assert.equal(truncated, false);
  });

  test("one under the limit is truncated by one", async () => {
    const { commits, truncated } = await read(4);

    assert.deepEqual(subjects(commits), [
      "Commit 2",
      "Commit 3",
      "Commit 4",
      "Commit 5",
    ]);
    assert.equal(truncated, true);
  });

  test("a limit above the count is not truncated", async () => {
    const { commits, truncated } = await read(500);

    assert.equal(commits.length, 5);
    assert.equal(truncated, false);
  });
});
