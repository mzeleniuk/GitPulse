import assert from "node:assert/strict";
import { test } from "node:test";

import { parseGroupBy, parseMaxCommits } from "../scripts/cli-common.ts";
import { resolveCliToggle, resolveFilters } from "../scripts/filters.ts";
import { truncationMessage } from "../scripts/git.ts";
import type { Config, Repo } from "../scripts/types.ts";

const NO_CLI = {
  allBranches: undefined,
  author: undefined,
  includeMergeCommits: undefined,
};

test("a toggle that no flag set is undefined", () => {
  assert.equal(
    resolveCliToggle("merge commits", [
      { flag: "--merges", value: undefined },
      { flag: "--include-merges", value: undefined },
    ]),
    undefined,
  );
});

test("a toggle takes the flag that was set, including false", () => {
  assert.equal(
    resolveCliToggle("merge commits", [
      { flag: "--merges", value: false },
      { flag: "--include-merges", value: undefined },
    ]),
    false,
  );

  assert.equal(
    resolveCliToggle("merge commits", [
      { flag: "--merges", value: undefined },
      { flag: "--include-merges", value: true },
    ]),
    true,
  );
});

test("a toggle accepts a flag and its alias when they agree", () => {
  assert.equal(
    resolveCliToggle("merge commits", [
      { flag: "--merges", value: true },
      { flag: "--include-merges", value: true },
    ]),
    true,
  );
});

test("a toggle rejects a flag and an alias that disagree", () => {
  assert.throws(
    () =>
      resolveCliToggle("branch scope", [
        { flag: "--all-branches", value: true },
        { flag: "--current-branch", value: false },
      ]),
    /Conflicting options for branch scope: --all-branches and --current-branch/,
  );
});

test("--max defaults when it is not given", () => {
  assert.equal(parseMaxCommits(undefined, 500), 500);
});

test("--max accepts a positive integer", () => {
  assert.equal(parseMaxCommits("1", 500), 1);
  assert.equal(parseMaxCommits(" 42 ", 500), 42);
});

test("--max rejects zero, negatives, fractions and words", () => {
  for (const value of ["0", "-1", "1.5", "abc", "", "1e3", "0x10"]) {
    assert.throws(() => parseMaxCommits(value, 500), /Invalid --max value/, `value ${JSON.stringify(value)}`);
  }
});

test("the truncation message names the shown count", () => {
  assert.equal(truncationMessage(500), "Showing the 500 most recent commits. Raise --max to see more.");
});

function config(overrides: Partial<Config> = {}): Config {
  return { repositories: [], ...overrides };
}

function repo(overrides: Partial<Repo> = {}): Repo {
  return { name: "app", path: "/app", ...overrides };
}

test("the built-in defaults apply when nothing is set", () => {
  assert.deepEqual(resolveFilters({ cli: NO_CLI, config: config() }), {
    allBranches: true,
    includeMergeCommits: false,
  });
});

test("the global config beats the built-in default", () => {
  const filters = resolveFilters({
    cli: NO_CLI,
    config: config({
      allBranches: false,
      defaultAuthor: "ann@example.com",
      includeMergeCommits: true,
    }),
  });

  assert.deepEqual(filters, {
    allBranches: false,
    author: "ann@example.com",
    includeMergeCommits: true,
  });
});

test("a repository can turn off an option the global config turned on", () => {
  const filters = resolveFilters({
    cli: NO_CLI,
    config: config({ allBranches: true, includeMergeCommits: true }),
    repo: repo({ allBranches: false, includeMergeCommits: false }),
  });

  assert.equal(filters.allBranches, false);
  assert.equal(filters.includeMergeCommits, false);
});

test("a repository can turn off an option that is on by default", () => {
  const filters = resolveFilters({
    cli: NO_CLI,
    config: config(),
    repo: repo({ allBranches: false }),
  });

  assert.equal(filters.allBranches, false);
});

test("a CLI flag beats the repository and the global config", () => {
  const filters = resolveFilters({
    cli: { ...NO_CLI, allBranches: false, includeMergeCommits: true },
    config: config({ allBranches: true, includeMergeCommits: false }),
    repo: repo({ allBranches: true, includeMergeCommits: false }),
  });

  assert.equal(filters.allBranches, false);
  assert.equal(filters.includeMergeCommits, true);
});

test("the repository author beats defaultAuthor, and --author beats both", () => {
  const options = {
    config: config({ defaultAuthor: "global@example.com" }),
    repo: repo({ author: "repo@example.com" }),
  };

  assert.equal(resolveFilters({ cli: NO_CLI, ...options }).author, "repo@example.com");

  assert.equal(
    resolveFilters({
      cli: { ...NO_CLI, author: "cli@example.com" },
      ...options,
    }).author,
    "cli@example.com",
  );
});

test("the repository author can be an array of literal names", () => {
  const filters = resolveFilters({
    cli: NO_CLI,
    config: config({ defaultAuthor: "global@example.com" }),
    repo: repo({ author: ["Ann (Work)", "bob+git@example.com"] }),
  });

  assert.equal(filters.author, "Ann \\(Work\\)|bob\\+git@example\\.com");
});

test("a repository without an author falls back to defaultAuthor", () => {
  const filters = resolveFilters({
    cli: NO_CLI,
    config: config({ defaultAuthor: ["Ann"] }),
    repo: repo(),
  });

  assert.equal(filters.author, "Ann");
});

test("every combination of CLI, repository and global values resolves in order", () => {
  const values = [undefined, true, false] as const;

  for (const cli of values) {
    for (const repoValue of values) {
      for (const global of values) {
        for (const key of ["allBranches", "includeMergeCommits"] as const) {
          const fallback = key === "allBranches";
          const expected = cli ?? repoValue ?? global ?? fallback;

          const filters = resolveFilters({
            cli: { ...NO_CLI, ...(cli !== undefined ? { [key]: cli } : {}) },
            config: config(global !== undefined ? { [key]: global } : {}),
            repo: repo(repoValue !== undefined ? { [key]: repoValue } : {}),
          });

          assert.equal(filters[key], expected, `${key} with cli=${cli}, repo=${repoValue}, global=${global}`);
        }
      }
    }
  }
});

test("--group-by defaults to repo and accepts repo, day and author", () => {
  assert.equal(parseGroupBy(undefined), "repo");
  assert.equal(parseGroupBy("repo"), "repo");
  assert.equal(parseGroupBy("day"), "day");
  assert.equal(parseGroupBy("author"), "author");
});

test("--group-by rejects any other value", () => {
  assert.throws(() => parseGroupBy("week"), /Invalid --group-by value: week\. Use repo, day, author\./);
  assert.throws(() => parseGroupBy(""), /Invalid --group-by value/);
  assert.throws(() => parseGroupBy("Day"), /Invalid --group-by value: Day/);
});
