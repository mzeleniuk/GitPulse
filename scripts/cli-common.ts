import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import { assertRangeOrder, parseDate, resolveDateField, resolvePeriod } from "./dates.ts";
import {
  excludeCommits,
  resolveCliAuthor,
  resolveCliToggle,
  resolveExclusions,
  resolveFilters,
  resolveRedactEmails,
} from "./filters.ts";
import { fetchRepo, getRemoteUrl, getRepoRoot, readCommits, truncationMessage } from "./git.ts";
import { resolveRequestedRepoSet } from "./repo-discovery.ts";
import { commitUrlBuilder } from "./remote-url.ts";
import { errorMessage } from "./utils.ts";
import type { Config, Filters, GroupBy, Repo, RepoCommits, RunOptions } from "./types.ts";

type CommonValues = ReturnType<typeof parseArgs<{ allowNegative: true; options: typeof commonOptions }>>["values"];

export const DEFAULT_CONCURRENCY = 4;
export const GROUP_BY_VALUES: readonly GroupBy[] = ["repo", "day", "author"];
export const REPO_FAILURE_EXIT_CODE = 2;

// Options that both CLI scripts accept. Each script spreads this object into
// its own parseArgs call, which must also set allowNegative.
export const commonOptions = {
  concurrency: {
    type: "string",
  },
  "date-field": {
    type: "string",
  },
  config: {
    type: "string",
    short: "c",
  },
  since: {
    type: "string",
  },
  until: {
    type: "string",
  },
  author: {
    type: "string",
    short: "a",
    multiple: true,
  },
  repos: {
    type: "string",
    short: "r",
  },
  merges: {
    type: "boolean",
  },
  "include-merges": {
    type: "boolean",
  },
  "all-branches": {
    type: "boolean",
  },
  "current-branch": {
    type: "boolean",
  },
  emails: {
    type: "boolean",
  },
  fetch: {
    type: "boolean",
  },
  max: {
    type: "string",
  },
  period: {
    type: "string",
  },
  help: {
    type: "boolean",
    short: "h",
  },
} as const satisfies ParseArgsOptionsConfig;

export function parseMaxCommits(value: string | undefined, defaultValue: number): number {
  if (value === undefined) return defaultValue;

  const maxCommits = Number(value);

  if (!/^\d+$/.test(value.trim()) || maxCommits < 1) {
    throw new Error(`Invalid --max value: ${value}. Use a positive integer.`);
  }

  return maxCommits;
}

export function parseConcurrency(value: string | undefined, defaultValue: number): number {
  if (value === undefined) return defaultValue;

  const concurrency = Number(value);

  if (!/^\d+$/.test(value.trim()) || concurrency < 1) {
    throw new Error(`Invalid --concurrency value: ${value}. Use a positive integer.`);
  }

  return concurrency;
}

export function parseGroupBy(value: string | undefined): GroupBy {
  if (value === undefined) return "repo";

  const groupBy = GROUP_BY_VALUES.find((candidate) => candidate === value);

  if (groupBy === undefined) {
    throw new Error(`Invalid --group-by value: ${value}. Use ${GROUP_BY_VALUES.join(", ")}.`);
  }

  return groupBy;
}

// --period picks the whole range, so it fails next to any other option that
// picks the range. The message names only the options the user passed.
function assertPeriodAlone(flags: { flag: string; value: unknown }[]): void {
  const given = flags.filter(({ value }) => value !== undefined && value !== false).map(({ flag }) => flag);

  if (given.length) {
    throw new Error(`--period cannot be combined with ${given.join(", ")}`);
  }
}

// Resolves the values shared by both scripts against the config. Each script
// passes its own default for the range and for --max. Without --since, the
// range comes from defaultRange, which may also report the number of days. A
// script that has its own way to pick the range passes it as fixedRange, which
// replaces --since, --until and defaultRange. --period also replaces them, and
// periodConflicts lists the options of the script that --period excludes.
export function resolveRunOptions(
  values: CommonValues,
  config: Config,
  defaults: {
    defaultRange: (until: Date) => { days?: number; since: Date };
    fixedRange?: { since: Date; until: Date };
    maxCommits: number;
    periodConflicts?: { flag: string; value: unknown }[];
    // The built-in default of the script for redactEmails. Defaults to false.
    redactEmails?: boolean;
  },
): RunOptions {
  let fixedRange = defaults.fixedRange;

  if (values.period !== undefined) {
    assertPeriodAlone([
      { flag: "--since", value: values.since },
      { flag: "--until", value: values.until },
      ...(defaults.periodConflicts ?? []),
    ]);

    fixedRange = resolvePeriod(values.period, new Date(), config.weekStartsOn);
  }

  const until = fixedRange?.until ?? (values.until ? parseDate(values.until, "until", { endOfDay: true }) : new Date());

  const range: { days?: number; since: Date } =
    fixedRange ?? (values.since ? { since: parseDate(values.since, "since") } : defaults.defaultRange(until));

  assertRangeOrder(range.since, until);

  const requestedRepoSet = resolveRequestedRepoSet(values.repos);

  const cli = {
    includeMergeCommits: resolveCliToggle("merge commits", [
      { flag: "--merges", value: values.merges },
      { flag: "--include-merges", value: values["include-merges"] },
    ]),
    allBranches: resolveCliToggle("branch scope", [
      { flag: "--all-branches", value: values["all-branches"] },
      {
        flag: "--current-branch",
        value: values["current-branch"] === undefined ? undefined : !values["current-branch"],
      },
    ]),
    author: resolveCliAuthor(values.author),
  };

  return {
    cli,
    concurrency: parseConcurrency(values.concurrency, config.concurrency ?? DEFAULT_CONCURRENCY),
    config,
    dateField: resolveDateField(values["date-field"], config),
    fetch: values.fetch === true,
    filters: resolveFilters({ cli, config }),
    maxCommits: parseMaxCommits(values.max, defaults.maxCommits),
    redactEmails: resolveRedactEmails(
      values.emails === undefined ? undefined : !values.emails,
      config,
      defaults.redactEmails,
    ),
    since: range.since,
    until,
    ...(range.days !== undefined ? { days: range.days } : {}),
    ...(requestedRepoSet !== undefined ? { requestedRepoSet } : {}),
  };
}

// Precedence for every option: CLI flag, repository config, global config,
// built-in default.
export function resolveRepoOptions(repo: Repo, run: RunOptions): Filters {
  return resolveFilters({ cli: run.cli, config: run.config, repo });
}

// Runs task for every item with at most limit calls in flight. The results
// keep the order of the items, whatever order the calls finish in.
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index] as T);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function readRepo(
  repo: Repo,
  run: RunOptions,
  options: { includeBodies: boolean; includeStats?: boolean },
): Promise<RepoCommits> {
  try {
    const repoRoot = await getRepoRoot(repo.path);
    const warnings: string[] = [];

    if (run.fetch) {
      console.error(`[${repo.name}] Fetching...`);
      const fetchWarning = await fetchRepo(repoRoot);

      if (fetchWarning) {
        warnings.push(fetchWarning);
        console.error(`[${repo.name}] Warning: ${fetchWarning}`);
      }
    }

    const filters = resolveRepoOptions(repo, run);
    const remoteUrl = await getRemoteUrl(repoRoot);

    const read = await readCommits({
      repoPath: repoRoot,
      since: run.since,
      until: run.until,
      includeMergeCommits: filters.includeMergeCommits,
      allBranches: filters.allBranches,
      includeBodies: options.includeBodies,
      includeStats: options.includeStats ?? false,
      maxCommits: run.maxCommits,
      dateField: run.dateField,
      ...(filters.author !== undefined ? { author: filters.author } : {}),
    });

    const { truncated } = read;
    const { commits, excludedCount } = excludeCommits(read.commits, resolveExclusions({ config: run.config, repo }));

    if (truncated) {
      console.error(`[${repo.name}] ${truncationMessage(read.commits.length)}`);
    }

    const commitUrl = commitUrlBuilder(remoteUrl, repo.webUrlTemplate);

    return {
      name: repo.name,
      path: repoRoot,
      commits: commitUrl ? commits.map((entry) => ({ ...entry, url: commitUrl(entry.hash) })) : commits,
      excludedCount,
      filters,
      truncated,
      warnings,
      ...(remoteUrl !== undefined ? { remoteUrl } : {}),
    };
  } catch (error) {
    return {
      name: repo.name,
      path: repo.path,
      error: errorMessage(error),
    };
  }
}

// Reads the commits of up to run.concurrency repositories at a time. The
// results keep the config order. A repository that fails gets an error entry,
// so one bad path does not stop the others. Fetch and truncation warnings also
// go to stderr, each line prefixed with the repository name.
export function collectRepoCommits(
  repos: Repo[],
  run: RunOptions,
  options: { includeBodies: boolean; includeStats?: boolean },
): Promise<RepoCommits[]> {
  return mapWithConcurrency(repos, run.concurrency, (repo) => readRepo(repo, run, options));
}

// Sets exit code 2 when any repository failed. The report is still printed.
// Exit code 1 is for fatal errors, see runCli.
export function setExitCodeForFailures(results: RepoCommits[]): void {
  if (results.some((result) => "error" in result)) {
    process.exitCode = REPO_FAILURE_EXIT_CODE;
  }
}

export function runCli(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exit(1);
  });
}
