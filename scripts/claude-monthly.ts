#!/usr/bin/env node

import { parseArgs } from "node:util";

import { aggregateRepoAttributionStats } from "./claude-attribution";
import {
  asBoolean,
  assertRangeOrder,
  asString,
  fetchRepo,
  filterRepos,
  formatLocalDateTime,
  getRepoRoot,
  loadConfig,
  parseDate,
  parseMaxCommits,
  readCommits,
  resolveCliAuthor,
  resolveCliToggle,
  resolveConfigPath,
  resolveFilters,
  resolveRedactEmails,
  resolveRequestedRepoSet,
  truncationMessage,
} from "./git-activity";

function showHelp() {
  console.log(`
Usage:
  npm run claude-monthly -- [options]

Options:
  -c, --config <path>          Path to config JSON. Defaults to ./weekly-git-agent-setup.json
      --since <date>           Start date/time. Defaults to start of current month (local).
                               A date without a time (2026-07-01) is local midnight
      --until <date>           End date/time. Defaults to now. A date without a time
                               (2026-07-27) includes that whole day
  -a, --author <regex>         Author filter, case insensitive extended regex.
                               Example: "me@example.com|My Name"
                               Repeat the option to match literal names or emails.
  -r, --repos <names>          Comma-separated repo names to include. Example: app,api
      --merges, --no-merges    Include or exclude merge commits. Overrides the config
                               (--include-merges is an alias for --merges)
      --all-branches, --no-all-branches
                               Read all local and remote branches or only the current
                               branch. Defaults to all branches. Overrides the config
                               (--current-branch is an alias for --no-all-branches)
      --fetch                  Run git fetch --all --prune before reading logs
      --max <number>           Maximum commits per repository. Keeps the most recent
                               commits and warns when older ones are cut.
                               Defaults to 5000
      --no-emails              Print author names without emails. Overrides config
                               redactEmails
  -h, --help                   Show help

Examples:
  npm run claude-monthly
  npm run claude-monthly -- --author "me@example.com|My Name"
  npm run claude-monthly -- --repos my-frontend-app,my-backend-api
  npm run claude-monthly -- --since 2026-07-01 --until 2026-07-27
`);
}

function startOfCurrentMonth(reference: Date): Date {
  return new Date(reference.getFullYear(), reference.getMonth(), 1, 0, 0, 0, 0);
}

export type RepoAttributionResult = {
  name: string;
  error?: string;
  stats?: ReturnType<typeof aggregateRepoAttributionStats>;
  truncated?: boolean;
  warnings?: string[];
};

export function formatReport(
  since: Date,
  until: Date,
  results: RepoAttributionResult[],
): string {
  const lines: string[] = [];

  lines.push("Claude commit attribution");
  lines.push(
    `Range: ${formatLocalDateTime(since)} → ${formatLocalDateTime(until)} (local)`,
  );
  lines.push("");

  for (const result of results) {
    lines.push(`=== ${result.name} ===`);

    if (result.error) {
      lines.push(`Error: ${result.error}`);
      lines.push("");
      continue;
    }

    for (const warning of result.warnings ?? []) {
      lines.push(`Warning: ${warning}`);
    }

    const stats = result.stats!;

    lines.push(
      `Commits: ${stats.totalCommits} total, ${stats.attributedCommits} with Claude attribution (${stats.attributionRate.toFixed(1)}%)`,
    );

    if (result.truncated) {
      lines.push(truncationMessage(stats.totalCommits));
    }

    if (stats.totalCommits === 0) {
      lines.push("");
      continue;
    }

    if (stats.byModel.length) {
      lines.push("");
      lines.push("By model (share of all commits):");

      for (const modelStat of stats.byModel) {
        lines.push(
          `  ${modelStat.model}: ${modelStat.count} (${modelStat.percentOfTotal.toFixed(1)}%)`,
        );
      }
    }

    if (stats.byAuthor.length) {
      lines.push("");
      lines.push("By author (attributed / total):");

      for (const authorStat of stats.byAuthor) {
        lines.push(
          `  ${authorStat.author}: ${authorStat.attributed}/${authorStat.total} (${authorStat.percent.toFixed(1)}%)`,
        );
      }
    }

    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

async function main() {
  const { values } = parseArgs({
    allowNegative: true,
    options: {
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
      help: {
        type: "boolean",
        short: "h",
      },
    },
  });

  if (asBoolean(values.help)) {
    showHelp();
    return;
  }

  const configPath = resolveConfigPath(asString(values.config));
  const config = loadConfig(configPath);

  const until = asString(values.until)
    ? parseDate(asString(values.until)!, "until", { endOfDay: true })
    : new Date();

  const since = asString(values.since)
    ? parseDate(asString(values.since)!, "since")
    : startOfCurrentMonth(new Date(until.getTime() - 1));

  assertRangeOrder(since, until);

  const requestedRepoSet = resolveRequestedRepoSet(asString(values.repos));

  const cliFilters = {
    includeMergeCommits: resolveCliToggle("merge commits", [
      { flag: "--merges", value: values.merges },
      { flag: "--include-merges", value: values["include-merges"] },
    ]),
    allBranches: resolveCliToggle("branch scope", [
      { flag: "--all-branches", value: values["all-branches"] },
      {
        flag: "--current-branch",
        value:
          values["current-branch"] === undefined
            ? undefined
            : !values["current-branch"],
      },
    ]),
    author: resolveCliAuthor(values.author),
  };

  const globalFilters = resolveFilters({ cli: cliFilters, config });

  const redactEmails = resolveRedactEmails(
    values.emails === undefined ? undefined : !values.emails,
    config,
  );

  const shouldFetch = asBoolean(values.fetch);
  const maxCommits = parseMaxCommits(asString(values.max), 5000);

  const repos = filterRepos(config, requestedRepoSet);
  const results: RepoAttributionResult[] = [];

  for (const repo of repos) {
    try {
      const repoRoot = await getRepoRoot(repo.path);
      const warnings: string[] = [];

      if (shouldFetch) {
        console.error(`[${repo.name}] Fetching...`);
        const fetchWarning = await fetchRepo(repoRoot);

        if (fetchWarning) {
          warnings.push(fetchWarning);
          console.error(`[${repo.name}] Warning: ${fetchWarning}`);
        }
      }

      const filters = resolveFilters({ cli: cliFilters, config, repo });

      const { commits, truncated } = await readCommits({
        repoPath: repoRoot,
        since,
        until,
        includeMergeCommits: filters.includeMergeCommits,
        allBranches: filters.allBranches,
        includeBodies: true,
        maxCommits,
        ...(filters.author !== undefined ? { author: filters.author } : {}),
      });

      if (truncated) {
        console.error(`[${repo.name}] ${truncationMessage(commits.length)}`);
      }

      results.push({
        name: repo.name,
        stats: aggregateRepoAttributionStats(commits, { redactEmails }),
        ...(warnings.length ? { warnings } : {}),
        ...(truncated ? { truncated } : {}),
      });
    } catch (error: any) {
      results.push({
        name: repo.name,
        error: error?.message || String(error),
      });
    }
  }

  console.log(formatReport(since, until, results));

  if (results.some((result) => result.error)) {
    process.exitCode = 2;
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
