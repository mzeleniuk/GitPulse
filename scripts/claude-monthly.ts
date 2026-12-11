#!/usr/bin/env node

import { parseArgs } from "node:util";

import { aggregateRepoAttributionStats } from "./claude-attribution";
import {
  collectRepoCommits,
  commonOptions,
  resolveRunOptions,
  runCli,
  setExitCodeForFailures,
} from "./cli-common";
import { loadConfig } from "./config";
import {
  asBoolean,
  asString,
  filterRepos,
  formatLocalDateTime,
  resolveConfigPath,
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
    options: commonOptions,
  });

  if (asBoolean(values.help)) {
    showHelp();
    return;
  }

  const config = loadConfig(resolveConfigPath(asString(values.config)));

  const run = resolveRunOptions(values, config, {
    defaultRange: (until) => ({
      since: startOfCurrentMonth(new Date(until.getTime() - 1)),
    }),
    maxCommits: 5000,
  });

  const collected = await collectRepoCommits(
    filterRepos(config, run.requestedRepoSet),
    run,
    { includeBodies: true },
  );

  const results: RepoAttributionResult[] = collected.map((repo) => {
    if ("error" in repo) {
      return { name: repo.name, error: repo.error };
    }

    return {
      name: repo.name,
      stats: aggregateRepoAttributionStats(repo.commits, {
        redactEmails: run.redactEmails,
      }),
      ...(repo.warnings.length ? { warnings: repo.warnings } : {}),
      ...(repo.truncated ? { truncated: repo.truncated } : {}),
    };
  });

  console.log(formatReport(run.since, run.until, results));
  setExitCodeForFailures(collected);
}

if (require.main === module) {
  runCli(main);
}
