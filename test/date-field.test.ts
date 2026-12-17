import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { parseArgs } from "node:util";

import { commonOptions, resolveRunOptions } from "../scripts/cli-common.ts";
import { validateConfig } from "../scripts/config.ts";
import { resolveDateField } from "../scripts/dates.ts";
import { readCommits } from "../scripts/git.ts";
import type { Commit, Config, Payload } from "../scripts/types.ts";
import { commit, createTempDir, initRepo } from "./helpers/git-repo.ts";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const CONFIG_PATH = "/etc/gitpulse.json";

const MAY = {
  since: new Date("2026-05-01T00:00:00Z"),
  until: new Date("2026-06-01T00:00:00Z"),
};

const BASE_OPTIONS = {
  ...MAY,
  allBranches: false,
  includeBodies: false,
  includeMergeCommits: false,
  maxCommits: 100,
};

function subjects(commits: Commit[]): string[] {
  return commits.map((entry) => entry.subject);
}

// Three commits. "Rebased" was written in April and committed in May.
// "Late" was written in May and committed in June. "Plain" has the same dates.
function createHistory(): string {
  const repo = initRepo();

  commit(repo, "Old", { date: "2026-03-01T10:00:00+00:00" });
  commit(repo, "Rebased", { date: "2026-04-10T10:00:00+00:00", committerDate: "2026-05-10T10:00:00+00:00" });
  commit(repo, "Plain", { date: "2026-05-20T10:00:00+00:00" });
  commit(repo, "Late", { date: "2026-05-25T10:00:00+00:00", committerDate: "2026-06-05T10:00:00+00:00" });

  return repo;
}

describe("readCommits with a date field", () => {
  let repo: string;

  before(() => {
    repo = createHistory();
  });

  test("the committer date is the default", async () => {
    const { commits, truncated } = await readCommits({ ...BASE_OPTIONS, repoPath: repo });

    assert.deepEqual(subjects(commits), ["Rebased", "Plain"]);
    assert.equal(truncated, false);
    assert.equal(commits[0]?.date, "2026-05-10T10:00:00Z");
  });

  test("the author date puts a rebased commit at its original date", async () => {
    const { commits, truncated } = await readCommits({ ...BASE_OPTIONS, dateField: "author", repoPath: repo });

    assert.deepEqual(subjects(commits), ["Plain", "Late"]);
    assert.equal(truncated, false);
    assert.equal(commits[0]?.date, "2026-05-20T10:00:00Z");
  });

  test("the author date range includes both ends", async () => {
    const { commits } = await readCommits({
      ...BASE_OPTIONS,
      dateField: "author",
      repoPath: repo,
      since: new Date("2026-04-10T10:00:00Z"),
      until: new Date("2026-05-20T10:00:00Z"),
    });

    assert.deepEqual(subjects(commits), ["Rebased", "Plain"]);
  });

  test("the author date order is oldest first", async () => {
    const { commits } = await readCommits({
      ...BASE_OPTIONS,
      dateField: "author",
      repoPath: repo,
      since: new Date("2026-01-01T00:00:00Z"),
    });

    assert.deepEqual(subjects(commits), ["Old", "Rebased", "Plain", "Late"]);
  });

  test("a Git limit that reaches before the range is not a truncation", async () => {
    const { commits, truncated } = await readCommits({
      ...BASE_OPTIONS,
      dateField: "author",
      maxCommits: 2,
      repoPath: repo,
    });

    assert.deepEqual(subjects(commits), ["Plain", "Late"]);
    assert.equal(truncated, false);
  });

  test("a Git limit that stops inside the range is a truncation", async () => {
    const { commits, truncated } = await readCommits({
      ...BASE_OPTIONS,
      dateField: "author",
      maxCommits: 1,
      repoPath: repo,
      since: new Date("2026-01-01T00:00:00Z"),
    });

    assert.deepEqual(subjects(commits), ["Late"]);
    assert.equal(truncated, true);
  });
});

describe("resolveDateField", () => {
  const config: Config = { repositories: [] };

  test("defaults to committer", () => {
    assert.equal(resolveDateField(undefined, config), "committer");
  });

  test("uses the config key and lets the flag override it", () => {
    assert.equal(resolveDateField(undefined, { ...config, dateField: "author" }), "author");
    assert.equal(resolveDateField("committer", { ...config, dateField: "author" }), "committer");
    assert.equal(resolveDateField("author", config), "author");
  });

  test("rejects an unknown flag value", () => {
    assert.throws(() => resolveDateField("both", config), /Invalid --date-field value: both\. Use committer, author\./);
  });

  test("resolveRunOptions carries the value", () => {
    const { values } = parseArgs({ allowNegative: true, args: ["--date-field", "author"], options: commonOptions });

    const run = resolveRunOptions(
      values,
      { repositories: [] },
      { defaultRange: () => ({ since: MAY.since }), maxCommits: 5 },
    );

    assert.equal(run.dateField, "author");
  });
});

describe("dateField config key", () => {
  test("accepts author and committer", () => {
    for (const dateField of ["author", "committer"]) {
      const { config, warnings } = validateConfig({ dateField, repositories: [] }, CONFIG_PATH);

      assert.equal(config.dateField, dateField);
      assert.deepEqual(warnings, []);
    }
  });

  test("is left out when the config has none", () => {
    assert.equal("dateField" in validateConfig({ repositories: [] }, CONFIG_PATH).config, false);
  });

  test("names the key for another value", () => {
    for (const [value, got] of [
      ["Author", `"Author"`],
      ["both", `"both"`],
      [1, "1"],
      [null, "null"],
    ] as const) {
      assert.throws(
        () => validateConfig({ dateField: value, repositories: [] }, CONFIG_PATH),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes(`\n  - dateField must be one of committer, author, got ${got}`),
        String(value),
      );
    }
  });
});

describe("--date-field on the command line", () => {
  let configPath: string;
  let configAuthorPath: string;

  function weekly(args: string[]): { payload: Payload; status: number | null; stderr: string } {
    const { GIT_PULSE_CONFIG: _ignored, WEEKLY_GIT_CONFIG: _ignoredLegacy, ...env } = process.env;

    const result = spawnSync(
      process.execPath,
      [
        path.join(PROJECT_ROOT, "scripts", "weekly-git-activity.ts"),
        "--json",
        "--since",
        "2026-05-01",
        "--until",
        "2026-05-31",
        ...args,
      ],
      { cwd: PROJECT_ROOT, encoding: "utf8", env },
    );

    return {
      payload: result.status === 0 ? (JSON.parse(result.stdout) as Payload) : ({} as Payload),
      status: result.status,
      stderr: result.stderr,
    };
  }

  function listed(payload: Payload): string[] {
    const repo = payload.repositories[0];

    assert.ok(repo && !("error" in repo));
    return repo.commits.map((entry) => entry.subject);
  }

  before(() => {
    const repo = createHistory();
    const dir = createTempDir();

    configPath = path.join(dir, "config.json");
    configAuthorPath = path.join(dir, "config-author.json");
    writeFileSync(configPath, JSON.stringify({ repositories: [repo] }));
    writeFileSync(configAuthorPath, JSON.stringify({ dateField: "author", repositories: [repo] }));
  });

  test("the default is the committer date", () => {
    assert.deepEqual(listed(weekly(["--config", configPath]).payload), ["Rebased", "Plain"]);
  });

  test("the flag selects the author date", () => {
    assert.deepEqual(listed(weekly(["--config", configPath, "--date-field", "author"]).payload), ["Plain", "Late"]);
  });

  test("the config key selects the author date and the flag overrides it", () => {
    assert.deepEqual(listed(weekly(["--config", configAuthorPath]).payload), ["Plain", "Late"]);
    assert.deepEqual(listed(weekly(["--config", configAuthorPath, "--date-field", "committer"]).payload), [
      "Rebased",
      "Plain",
    ]);
  });

  test("an unknown value fails with exit code 1", () => {
    const result = weekly(["--config", configPath, "--date-field", "both"]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid --date-field value: both\. Use committer, author\./);
  });
});
