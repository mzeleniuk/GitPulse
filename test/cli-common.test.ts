import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterEach, before, describe, mock, test } from "node:test";
import { parseArgs } from "node:util";

import {
  collectRepoCommits,
  commonOptions,
  mapWithConcurrency,
  REPO_FAILURE_EXIT_CODE,
  resolveRepoOptions,
  resolveRunOptions,
  runCli,
  setExitCodeForFailures,
} from "../scripts/cli-common.ts";
import { truncationMessage } from "../scripts/git.ts";
import type { Config, Repo, RepoCommits } from "../scripts/types.ts";
import { commit, createTempDir, type Identity, initRepo, runGit } from "./helpers/git-repo.ts";

const ANN: Identity = { email: "ann@example.com", name: "Ann" };
const BOB: Identity = { email: "bob@example.com", name: "Bob" };
const MAY = ["--since", "2026-05-01", "--until", "2026-05-31"];
const CONFIG: Config = { repositories: [] };

const DEFAULTS = {
  defaultRange: (until: Date) => ({
    days: 7,
    since: new Date(until.getTime() - 7 * 24 * 60 * 60 * 1000),
  }),
  maxCommits: 500,
};

function parse(args: string[]) {
  return parseArgs({
    allowNegative: true,
    args,
    options: commonOptions,
  }).values;
}

function resolve(args: string[], config: Config = CONFIG) {
  return resolveRunOptions(parse(args), config, DEFAULTS);
}

function stderrLines(errors: ReturnType<typeof mock.method>): string[] {
  return errors.mock.calls.map((call) => String(call.arguments[0]));
}

afterEach(() => {
  mock.restoreAll();
});

describe("commonOptions", () => {
  test("parse the flags both scripts share", () => {
    const values = parse(["--config", "a.json", "-a", "Ann", "-a", "Bob", "-r", "app,api", "--fetch", "--max", "9"]);

    assert.equal(values.config, "a.json");
    assert.deepEqual(values.author, ["Ann", "Bob"]);
    assert.equal(values.repos, "app,api");
    assert.equal(values.fetch, true);
    assert.equal(values.max, "9");
  });

  test("accept negated flags", () => {
    const values = parse(["--no-merges", "--no-all-branches", "--no-emails"]);

    assert.equal(values.merges, false);
    assert.equal(values["all-branches"], false);
    assert.equal(values.emails, false);
  });
});

describe("resolveRunOptions", () => {
  test("use the defaults when no flag is given", () => {
    const before = Date.now();
    const run = resolve([]);
    const after = Date.now();

    assert.ok(run.until.getTime() >= before && run.until.getTime() <= after);
    assert.equal(run.days, 7);
    assert.equal(run.since.getTime(), run.until.getTime() - 7 * 86_400_000);
    assert.equal(run.maxCommits, 500);
    assert.equal(run.fetch, false);
    assert.equal(run.redactEmails, false);
    assert.deepEqual(run.filters, {
      allBranches: true,
      includeMergeCommits: false,
    });
    assert.deepEqual(run.cli, {
      allBranches: undefined,
      author: undefined,
      includeMergeCommits: undefined,
    });
    assert.equal("requestedRepoSet" in run, false);
  });

  test("pass the resolved end of the range to defaultRange", () => {
    let received: Date | undefined;

    const run = resolveRunOptions(parse(["--until", "2026-05-27"]), CONFIG, {
      defaultRange: (until) => {
        received = until;
        return { since: new Date(2026, 4, 1) };
      },
      maxCommits: 10,
    });

    assert.equal(received?.getTime(), run.until.getTime());
    assert.equal(run.since.getTime(), new Date(2026, 4, 1).getTime());
    assert.equal("days" in run, false);
  });

  test("treat date-only values as local days and include the end day", () => {
    const run = resolve(["--since", "2026-05-20", "--until", "2026-05-27"]);

    assert.equal(run.since.getTime(), new Date(2026, 4, 20).getTime());
    assert.equal(run.until.getTime(), new Date(2026, 4, 28).getTime());
  });

  test("skip defaultRange when --since is given", () => {
    const run = resolveRunOptions(parse(["--since", "2026-05-01"]), CONFIG, {
      defaultRange: () => {
        throw new Error("defaultRange must not run");
      },
      maxCommits: 10,
    });

    assert.equal(run.since.getTime(), new Date(2026, 4, 1).getTime());
    assert.equal("days" in run, false);
  });

  test("use fixedRange instead of the flags and defaultRange", () => {
    const fixedRange = { since: new Date(2026, 5, 1), until: new Date(2026, 6, 1) };

    const run = resolveRunOptions(parse(["--since", "2026-01-01", "--until", "2026-01-02"]), CONFIG, {
      defaultRange: () => {
        throw new Error("defaultRange must not run");
      },
      fixedRange,
      maxCommits: 10,
    });

    assert.equal(run.since.getTime(), fixedRange.since.getTime());
    assert.equal(run.until.getTime(), fixedRange.until.getTime());
    assert.equal("days" in run, false);
  });

  test("use the range of --period and skip defaultRange", () => {
    const before = new Date();
    const run = resolveRunOptions(parse(["--period", "last-month"]), CONFIG, {
      defaultRange: () => {
        throw new Error("defaultRange must not run");
      },
      maxCommits: 10,
    });

    const lastMonth = new Date(before.getFullYear(), before.getMonth() - 1, 1);

    assert.equal(run.since.getTime(), lastMonth.getTime());
    assert.equal(run.until.getTime(), new Date(before.getFullYear(), before.getMonth(), 1).getTime());
    assert.equal("days" in run, false);
  });

  test("end a current period at now", () => {
    const before = Date.now();
    const run = resolve(["--period", "this-week"]);
    const after = Date.now();

    assert.ok(run.until.getTime() >= before && run.until.getTime() <= after);
    assert.ok(run.since.getTime() <= before);
  });

  test("start the week of --period on config weekStartsOn", () => {
    const monday = resolve(["--period", "this-week"], { repositories: [] }).since;
    const sunday = resolve(["--period", "this-week"], { repositories: [], weekStartsOn: "sunday" }).since;

    assert.equal(monday.getDay(), 1);
    assert.equal(sunday.getDay(), 0);
  });

  test("reject --period next to --since, --until or a script option, naming each one", () => {
    assert.throws(
      () => resolve(["--period", "today", "--since", "2026-05-01"]),
      /--period cannot be combined with --since$/,
    );
    assert.throws(
      () => resolve(["--period", "today", "--until", "2026-05-01"]),
      /--period cannot be combined with --until$/,
    );

    assert.throws(
      () => resolve(["--period", "today", "--since", "2026-05-01", "--until", "2026-05-02"]),
      /--period cannot be combined with --since, --until$/,
    );

    assert.throws(
      () =>
        resolveRunOptions(parse(["--period", "today"]), CONFIG, {
          ...DEFAULTS,
          periodConflicts: [{ flag: "--days", value: "3" }],
        }),
      /--period cannot be combined with --days$/,
    );
  });

  test("reject an unknown --period", () => {
    assert.throws(() => resolve(["--period", "last-year"]), /Invalid --period value: last-year/);
  });

  test("treat an empty --since and --until as not given", () => {
    const run = resolve(["--since", "", "--until", ""]);
    assert.equal(run.days, 7);
  });

  test("reject an unparsable date", () => {
    assert.throws(() => resolve(["--since", "garbage"]), /Invalid since date/);
    assert.throws(() => resolve(["--until", "garbage"]), /Invalid until date/);
  });

  test("reject a range that is not in order", () => {
    assert.throws(() => resolve(["--since", "2026-05-27", "--until", "2026-05-20"]), /must be before/);
  });

  test("validate --max and keep the script default", () => {
    assert.equal(resolve(["--max", "25"]).maxCommits, 25);
    assert.throws(() => resolve(["--max", "0"]), /Invalid --max value: 0/);
    assert.throws(() => resolve(["--max", "abc"]), /Invalid --max value: abc/);
  });

  test("resolve --concurrency from the flag, the config and the default of 4", () => {
    assert.equal(resolve([]).concurrency, 4);
    assert.equal(resolve([], { concurrency: 2, repositories: [] }).concurrency, 2);
    assert.equal(resolve(["--concurrency", "7"], { concurrency: 2, repositories: [] }).concurrency, 7);
    assert.throws(() => resolve(["--concurrency", "0"]), /Invalid --concurrency value: 0/);
    assert.throws(() => resolve(["--concurrency", "abc"]), /Invalid --concurrency value: abc/);
  });

  test("read --fetch", () => {
    assert.equal(resolve(["--fetch"]).fetch, true);
  });

  test("let the CLI flags win over the config in both directions", () => {
    const config: Config = {
      allBranches: false,
      includeMergeCommits: true,
      repositories: [],
    };

    assert.deepEqual(resolve([], config).filters, {
      allBranches: false,
      includeMergeCommits: true,
    });

    assert.deepEqual(resolve(["--no-merges", "--all-branches"], config).filters, {
      allBranches: true,
      includeMergeCommits: false,
    });

    assert.deepEqual(resolve(["--include-merges", "--current-branch"]).filters, {
      allBranches: false,
      includeMergeCommits: true,
    });
  });

  test("reject a flag and an alias that disagree", () => {
    assert.throws(() => resolve(["--merges", "--no-include-merges"]), /Conflicting options for merge commits/);
    assert.throws(() => resolve(["--all-branches", "--current-branch"]), /Conflicting options for branch scope/);
  });

  test("read one --author as a regex and repeated values as literals", () => {
    assert.equal(resolve(["-a", "ann@example.com|Bob"]).cli.author, "ann@example.com|Bob");
    assert.equal(
      resolve(["-a", "Ann (Work)", "-a", "b+c@example.com"]).cli.author,
      "Ann \\(Work\\)|b\\+c@example\\.com",
    );
  });

  test("put the config author in the global filters", () => {
    const run = resolve([], { defaultAuthor: "Ann", repositories: [] });

    assert.equal(run.filters.author, "Ann");
    assert.equal(run.cli.author, undefined);
  });

  test("turn --repos into a set", () => {
    assert.deepEqual(resolve(["--repos", "app, api"]).requestedRepoSet, new Set(["app", "api"]));
  });

  test("let --no-emails win over redactEmails in the config", () => {
    const redacting: Config = { redactEmails: true, repositories: [] };

    assert.equal(resolve([], redacting).redactEmails, true);
    assert.equal(resolve(["--emails"], redacting).redactEmails, false);
    assert.equal(resolve(["--no-emails"]).redactEmails, true);
  });

  test("use the redactEmails default of the script below the flag and the config", () => {
    const keeping: Config = { redactEmails: false, repositories: [] };
    const redact = (args: string[], config: Config = CONFIG) =>
      resolveRunOptions(parse(args), config, { ...DEFAULTS, redactEmails: true }).redactEmails;

    assert.equal(redact([]), true);
    assert.equal(redact(["--emails"]), false);
    assert.equal(redact([], keeping), false);
    assert.equal(redact(["--no-emails"], keeping), true);
  });
});

describe("resolveRepoOptions", () => {
  const repo: Repo = {
    allBranches: false,
    author: "Ann",
    includeMergeCommits: true,
    name: "app",
    path: "/srv/app",
  };

  const config: Config = {
    allBranches: true,
    defaultAuthor: "Bob",
    includeMergeCommits: false,
    repositories: [],
  };

  test("let the repository win over the global config", () => {
    assert.deepEqual(resolveRepoOptions(repo, resolve([], config)), {
      allBranches: false,
      author: "Ann",
      includeMergeCommits: true,
    });
  });

  test("let the CLI win over the repository", () => {
    const run = resolve(["--all-branches", "--no-merges", "--author", "Cy"], config);

    assert.deepEqual(resolveRepoOptions(repo, run), {
      allBranches: true,
      author: "Cy",
      includeMergeCommits: false,
    });
  });

  test("fall back to the global config and the built-in default", () => {
    const bare: Repo = { name: "bare", path: "/srv/bare" };

    assert.deepEqual(resolveRepoOptions(bare, resolve([], config)), {
      allBranches: true,
      author: "Bob",
      includeMergeCommits: false,
    });

    assert.deepEqual(resolveRepoOptions(bare, resolve([])), {
      allBranches: true,
      includeMergeCommits: false,
    });
  });
});

describe("mapWithConcurrency", () => {
  test("keeps the item order when the tasks finish in another order", async () => {
    const delays = [30, 5, 20, 1];

    const results = await mapWithConcurrency(delays, 4, async (delay) => {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
      return delay;
    });

    assert.deepEqual(results, delays);
  });

  test("never runs more tasks than the limit", async () => {
    let running = 0;
    let peak = 0;

    await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
      running -= 1;
    });

    assert.equal(peak, 3);
  });

  test("handles an empty list and a limit above the item count", async () => {
    assert.deepEqual(await mapWithConcurrency([], 4, (item: number) => Promise.resolve(item)), []);
    assert.deepEqual(await mapWithConcurrency([1, 2], 10, (item) => Promise.resolve(item * 2)), [2, 4]);
  });
});

describe("collectRepoCommits", () => {
  let alpha: string;
  let beta: string;
  let broken: string;
  let hosted: string;
  let missing: string;

  before(() => {
    alpha = initRepo();

    commit(alpha, "Add parser", {
      date: "2026-05-10T10:00:00+00:00",
      identity: ANN,
    });

    commit(alpha, "Add report\n\nBody line", {
      date: "2026-05-11T10:00:00+00:00",
      identity: BOB,
    });

    commit(alpha, "Fix report", {
      date: "2026-05-12T10:00:00+00:00",
      identity: ANN,
    });

    runGit(alpha, ["remote", "add", "origin", "https://user:ghp_secret@example.com/org/alpha.git"]);
    beta = initRepo();

    commit(beta, "Beta work", {
      date: "2026-05-15T10:00:00+00:00",
      identity: ANN,
    });

    hosted = initRepo();

    commit(hosted, "Hosted work", {
      date: "2026-05-17T10:00:00+00:00",
      identity: ANN,
    });

    runGit(hosted, ["remote", "add", "origin", "git@github.com:org/hosted.git"]);

    broken = initRepo();

    commit(broken, "Broken remote", {
      date: "2026-05-16T10:00:00+00:00",
      identity: ANN,
    });

    runGit(broken, ["remote", "add", "origin", path.join(createTempDir(), "nope.git")]);
    missing = path.join(createTempDir(), "missing");
  });

  function collect(
    repos: Repo[],
    args: string[] = [],
    options: { includeBodies?: boolean; config?: Config } = {},
  ): Promise<RepoCommits[]> {
    const run = resolve([...MAY, ...args], options.config);

    return collectRepoCommits(repos, run, {
      includeBodies: options.includeBodies ?? false,
    });
  }

  function onlyEntry(results: RepoCommits[]) {
    const [entry] = results;

    assert.ok(entry && !("error" in entry), "expected a repository entry");
    return entry;
  }

  test("gives the same results at every concurrency", async () => {
    const repos: Repo[] = [
      { name: "beta", path: beta },
      { name: "missing", path: missing },
      { name: "alpha", path: alpha },
      { name: "broken", path: broken },
    ];

    const sequential = await collect(repos, ["--concurrency", "1"]);

    assert.deepEqual(await collect(repos, ["--concurrency", "4"]), sequential);
    assert.deepEqual(
      sequential.map((result) => result.name),
      ["beta", "missing", "alpha", "broken"],
    );
  });

  test("returns the commits of each repository in config order", async () => {
    const results = await collect([
      { name: "beta", path: beta },
      { name: "alpha", path: alpha },
    ]);

    assert.deepEqual(
      results.map((result) => result.name),
      ["beta", "alpha"],
    );

    const [first, second] = results;

    assert.ok(first && !("error" in first));
    assert.ok(second && !("error" in second));
    assert.deepEqual(
      first.commits.map((entry) => entry.subject),
      ["Beta work"],
    );
    assert.deepEqual(
      second.commits.map((entry) => entry.subject),
      ["Add parser", "Add report", "Fix report"],
    );
  });

  test("reports the repository root, filters, warnings and truncation", async () => {
    const entry = onlyEntry(await collect([{ name: "alpha", path: alpha }]));

    assert.equal(entry.path, alpha);
    assert.deepEqual(entry.filters, {
      allBranches: true,
      includeMergeCommits: false,
    });
    assert.deepEqual(entry.warnings, []);
    assert.equal(entry.truncated, false);
  });

  test("resolves the repository root from a subdirectory", async () => {
    const subdirectory = path.join(alpha, "src");

    mkdirSync(subdirectory);

    const entry = onlyEntry(await collect([{ name: "alpha", path: subdirectory }]));
    assert.equal(entry.path, alpha);
  });

  test("drops credentials from the remote URL", async () => {
    const entry = onlyEntry(await collect([{ name: "alpha", path: alpha }]));
    assert.equal(entry.remoteUrl, "https://example.com/org/alpha.git");
  });

  test("leaves remoteUrl out when there is no remote", async () => {
    const entry = onlyEntry(await collect([{ name: "beta", path: beta }]));
    assert.equal("remoteUrl" in entry, false);
  });

  test("gives each commit a url when the remote is on a known host", async () => {
    const entry = onlyEntry(await collect([{ name: "hosted", path: hosted }]));

    assert.equal(entry.commits.length, 1);

    for (const entryCommit of entry.commits) {
      assert.equal(entryCommit.url, `https://github.com/org/hosted/commit/${entryCommit.hash}`);
    }
  });

  test("builds the url from the webUrlTemplate of the repository", async () => {
    const entry = onlyEntry(
      await collect([
        {
          name: "alpha",
          path: alpha,
          webUrlTemplate: "https://git.example.com/{path}/commit/{hash}",
        },
      ]),
    );

    assert.equal(entry.commits.length, 3);

    for (const entryCommit of entry.commits) {
      assert.equal(entryCommit.url, `https://git.example.com/org/alpha/commit/${entryCommit.hash}`);
    }
  });

  test("a webUrlTemplate works for a repository without a remote unless it needs {path}", async () => {
    const plain = onlyEntry(
      await collect([{ name: "beta", path: beta, webUrlTemplate: "https://git.example.com/beta/commit/{hash}" }]),
    );

    const needsPath = onlyEntry(
      await collect([{ name: "beta", path: beta, webUrlTemplate: "https://git.example.com/{path}/commit/{hash}" }]),
    );

    assert.equal(plain.commits[0]?.url, `https://git.example.com/beta/commit/${plain.commits[0]?.hash}`);
    assert.equal("url" in (needsPath.commits[0] ?? {}), false);
  });

  test("leaves url out without a known host or a template", async () => {
    const results = await collect([
      { name: "alpha", path: alpha },
      { name: "beta", path: beta },
    ]);

    assert.equal(results.length, 2);

    for (const result of results) {
      assert.ok(!("error" in result));
      assert.equal(
        result.commits.some((entryCommit) => "url" in entryCommit),
        false,
      );
    }
  });

  test("includes bodies only when asked", async () => {
    const without = onlyEntry(await collect([{ name: "alpha", path: alpha }]));
    const withBodies = onlyEntry(
      await collect([{ name: "alpha", path: alpha }], [], {
        includeBodies: true,
      }),
    );

    assert.equal(
      without.commits.some((entry) => "body" in entry),
      false,
    );
    assert.equal(withBodies.commits.find((entry) => entry.subject === "Add report")?.body, "Body line");
  });

  test("applies the per-repository filters", async () => {
    const entry = onlyEntry(await collect([{ author: "Bob", name: "alpha", path: alpha }]));

    assert.deepEqual(entry.filters, {
      allBranches: true,
      author: "Bob",
      includeMergeCommits: false,
    });
    assert.deepEqual(
      entry.commits.map((commitEntry) => commitEntry.subject),
      ["Add report"],
    );
  });

  test("lets the CLI author win over the repository author", async () => {
    const entry = onlyEntry(await collect([{ author: "Bob", name: "alpha", path: alpha }], ["--author", "Ann"]));

    assert.deepEqual(
      entry.commits.map((commitEntry) => commitEntry.subject),
      ["Add parser", "Fix report"],
    );
  });

  test("returns an error entry for a missing path and keeps going", async () => {
    const errors = mock.method(console, "error", () => {});

    const results = await collect([
      { name: "ghost", path: missing },
      { name: "beta", path: beta },
    ]);

    const [ghost, second] = results;

    assert.ok(ghost && "error" in ghost);
    assert.equal(ghost.name, "ghost");
    assert.equal(ghost.path, missing);
    assert.match(ghost.error, /Repository path does not exist/);
    assert.ok(second && !("error" in second));
    assert.equal(second.commits.length, 1);
    assert.deepEqual(stderrLines(errors), []);
  });

  test("returns an error entry for a directory that is not a repository", async () => {
    const [entry] = await collect([{ name: "plain", path: createTempDir() }]);

    assert.ok(entry && "error" in entry);
    assert.match(entry.error, /not a git repository/i);
  });

  test("keeps the newest commits and warns on stderr when --max cuts", async () => {
    const errors = mock.method(console, "error", () => {});
    const entry = onlyEntry(await collect([{ name: "alpha", path: alpha }], ["--max", "2"]));

    assert.equal(entry.truncated, true);
    assert.deepEqual(
      entry.commits.map((commitEntry) => commitEntry.subject),
      ["Add report", "Fix report"],
    );
    assert.deepEqual(stderrLines(errors), [`[alpha] ${truncationMessage(2)}`]);
  });

  test("does not fetch unless asked", async () => {
    const errors = mock.method(console, "error", () => {});
    const entry = onlyEntry(await collect([{ name: "broken", path: broken }]));

    assert.deepEqual(entry.warnings, []);
    assert.deepEqual(stderrLines(errors), []);
  });

  test("turns a failed fetch into a warning and still reads the log", async () => {
    const errors = mock.method(console, "error", () => {});
    const entry = onlyEntry(await collect([{ name: "broken", path: broken }], ["--fetch"]));

    assert.equal(entry.warnings.length, 1);
    assert.match(entry.warnings[0] ?? "", /^git fetch failed: /);
    assert.deepEqual(
      entry.commits.map((commitEntry) => commitEntry.subject),
      ["Broken remote"],
    );

    const lines = stderrLines(errors);

    assert.equal(lines[0], "[broken] Fetching...");
    assert.equal(lines[1], `[broken] Warning: ${entry.warnings[0]}`);
    assert.equal(lines.length, 2);
  });
});

describe("setExitCodeForFailures", () => {
  const entry: RepoCommits = {
    commits: [],
    excludedCount: 0,
    filters: { allBranches: true, includeMergeCommits: false },
    name: "ok",
    path: "/srv/ok",
    truncated: false,
    warnings: [],
  };

  const failure: RepoCommits = { error: "boom", name: "bad", path: "/srv/bad" };

  function withExitCode(action: () => void): typeof process.exitCode {
    const original = process.exitCode;

    try {
      process.exitCode = undefined;
      action();
      return process.exitCode;
    } finally {
      process.exitCode = original;
    }
  }

  test("leaves the exit code alone when every repository worked", () => {
    assert.equal(
      withExitCode(() => setExitCodeForFailures([entry, entry])),
      undefined,
    );
  });

  test("sets exit code 2 when a repository failed", () => {
    assert.equal(REPO_FAILURE_EXIT_CODE, 2);
    assert.equal(
      withExitCode(() => setExitCodeForFailures([entry, failure])),
      2,
    );
  });
});

describe("runCli", () => {
  function runAndWait(main: () => Promise<void>): Promise<unknown[]> {
    return new Promise((resolveExit) => {
      mock.method(process, "exit", ((code?: number) => {
        resolveExit([code]);
      }) as typeof process.exit);

      runCli(main);
      setImmediate(() => resolveExit([]));
    });
  }

  test("prints the message of an error and exits with code 1", async () => {
    const errors = mock.method(console, "error", () => {});

    const exits = await runAndWait(() => Promise.reject(new Error("Config file not found: x.json")));

    assert.deepEqual(exits, [1]);
    assert.deepEqual(stderrLines(errors), ["Config file not found: x.json"]);
  });

  test("prints a thrown value that is not an Error", async () => {
    const errors = mock.method(console, "error", () => {});
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test is a rejection that is not an Error
    const exits = await runAndWait(() => Promise.reject("plain text"));

    assert.deepEqual(exits, [1]);
    assert.deepEqual(stderrLines(errors), ["plain text"]);
  });

  test("does not exit when main succeeds", async () => {
    const errors = mock.method(console, "error", () => {});
    const exits = await runAndWait(async () => {});

    assert.deepEqual(exits, []);
    assert.deepEqual(stderrLines(errors), []);
  });
});
