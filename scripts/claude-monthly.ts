import { parseArgs } from "node:util";

import {
  aggregateRepoAttributionStats,
  aggregateTotalAttributionStats,
  buildAttributionRules,
} from "./claude-attribution.ts";
import { collectRepoCommits, commonOptions, resolveRunOptions, runCli, setExitCodeForFailures } from "./cli-common.ts";
import { loadConfig } from "./config.ts";
import { formatLocalDateTime, parseMonth } from "./dates.ts";
import { excludedMessage, redactFilters } from "./filters.ts";
import { truncationMessage } from "./git.ts";
import { filterRepos, resolveConfigPath } from "./repo-discovery.ts";
import type { AttributionPayload, RepoAttributionResult, RepoAttributionStats } from "./types.ts";

function showHelp() {
  console.log(`
Usage:
  npm run claude-monthly -- [options]

Options:
  -c, --config <path>          Path to config JSON. Defaults to $GIT_PULSE_CONFIG,
                               then ./git-pulse.config.json
      --since <date>           Start date/time. Defaults to start of current month (local).
                               A date without a time (2026-07-01) is local midnight
      --until <date>           End date/time. Defaults to now. A date without a time
                               (2026-07-27) includes that whole day
      --month <YYYY-MM>        One calendar month in local time, from its first day to
                               the first day of the next month. Example: 2026-07
                               Cannot be combined with --since or --until
      --period <name>          A named period in local time: today, yesterday, this-week,
                               last-week, this-month or last-month. A week starts on
                               config weekStartsOn, Monday by default. The current period
                               ends now. Cannot be combined with --month, --since or --until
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
      --date-field <name>      Date that the range and the report use: committer (default)
                               or author. Author reads the newest --max commits and
                               filters them by author date. Overrides config dateField
      --fetch                  Run git fetch --all --prune before reading logs
      --max <number>           Maximum commits per repository. Keeps the most recent
                               commits and warns when older ones are cut.
                               Defaults to 5000
      --concurrency <number>   Repositories to read at the same time. Defaults to
                               config concurrency, then 4. The output keeps config order
      --json                   Output JSON instead of text
      --no-emails              Print author names without emails. Overrides config
                               redactEmails
  -h, --help                   Show help

Excluded commits:
  The config keys "excludeAuthors" and "excludeSubjects" list case insensitive regular
  expressions. A commit whose "Name <email>" or subject matches one is left out of the
  counts, and the report shows how many. See the README.

Attribution:
  A commit counts when a line of its message starts with Co-Authored-By: and has an
  email that a detector matches. The built-in detector matches Claude. Add detectors
  for other tools and group model names with the config key "attribution". See the README.

Examples:
  npm run claude-monthly
  npm run claude-monthly -- --author "me@example.com|My Name"
  npm run claude-monthly -- --repos my-frontend-app,my-backend-api
  npm run claude-monthly -- --since 2026-07-01 --until 2026-07-27
  npm run claude-monthly -- --month 2026-06 --json
  npm run claude-monthly -- --period last-month
  npm run claude-monthly -- --period last-month --date-field author
`);
}

function startOfCurrentMonth(reference: Date): Date {
  return new Date(reference.getFullYear(), reference.getMonth(), 1, 0, 0, 0, 0);
}

function formatStats(stats: RepoAttributionStats, notes: string[] = []): string[] {
  const lines: string[] = [];

  lines.push(
    `Commits: ${stats.totalCommits} total, ${stats.attributedCommits} with AI attribution (${stats.attributionRate.toFixed(1)}%)`,
  );
  lines.push(...notes);

  if (stats.totalCommits === 0) {
    return lines;
  }

  if (stats.byTool.length) {
    lines.push("");
    lines.push("By tool (share of all commits):");

    for (const toolStat of stats.byTool) {
      lines.push(`  ${toolStat.tool}: ${toolStat.count} (${toolStat.percentOfTotal.toFixed(1)}%)`);
    }
  }

  if (stats.byModel.length) {
    lines.push("");
    lines.push("By model (share of all commits):");

    for (const modelStat of stats.byModel) {
      lines.push(`  ${modelStat.model}: ${modelStat.count} (${modelStat.percentOfTotal.toFixed(1)}%)`);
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

  return lines;
}

// The "All repositories" block shows only when the report has more than one
// repository, because with one repository it repeats that block.
export function formatReport(
  since: Date,
  until: Date,
  results: RepoAttributionResult[],
  totals?: RepoAttributionStats,
): string {
  const lines: string[] = [];

  lines.push("AI commit attribution");
  lines.push(`Range: ${formatLocalDateTime(since)} → ${formatLocalDateTime(until)} (local)`);
  lines.push("");

  if (totals && results.length > 1) {
    lines.push("=== All repositories ===");
    lines.push(...formatStats(totals));
    lines.push("");
  }

  for (const result of results) {
    lines.push(`=== ${result.name} ===`);

    if ("error" in result) {
      lines.push(`Error: ${result.error}`);
      lines.push("");
      continue;
    }

    for (const warning of result.warnings ?? []) {
      lines.push(`Warning: ${warning}`);
    }

    const notes: string[] = [];

    if (result.excludedCount) {
      notes.push(`${excludedMessage(result.excludedCount)}.`);
    }

    if (result.truncated) {
      notes.push(truncationMessage(result.stats.totalCommits + (result.excludedCount ?? 0)));
    }

    lines.push(...formatStats(result.stats, notes));
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

async function main() {
  const { values } = parseArgs({
    allowNegative: true,
    options: {
      ...commonOptions,
      json: {
        type: "boolean",
      },
      month: {
        type: "string",
      },
    },
  });

  if (values.help) {
    showHelp();
    return;
  }

  const config = loadConfig(resolveConfigPath(values.config));

  if (values.month !== undefined && (values.since || values.until)) {
    throw new Error("--month cannot be combined with --since or --until");
  }

  const run = resolveRunOptions(values, config, {
    defaultRange: (until) => ({
      since: startOfCurrentMonth(new Date(until.getTime() - 1)),
    }),
    maxCommits: 5000,
    periodConflicts: [{ flag: "--month", value: values.month }],
    ...(values.month !== undefined ? { fixedRange: parseMonth(values.month) } : {}),
  });

  const collected = await collectRepoCommits(await filterRepos(config, run.requestedRepoSet), run, {
    includeBodies: true,
  });

  const rules = buildAttributionRules(config.attribution);

  const results: RepoAttributionResult[] = collected.map((repo) => {
    if ("error" in repo) {
      return { name: repo.name, error: repo.error };
    }

    return {
      name: repo.name,
      filters: run.redactEmails ? redactFilters(repo.filters) : repo.filters,
      stats: aggregateRepoAttributionStats(repo.commits, {
        redactEmails: run.redactEmails,
        rules,
      }),
      ...(repo.excludedCount ? { excludedCount: repo.excludedCount } : {}),
      ...(repo.warnings.length ? { warnings: repo.warnings } : {}),
      ...(repo.truncated ? { truncated: repo.truncated } : {}),
    };
  });

  const totals = aggregateTotalAttributionStats(
    collected.flatMap((repo) => ("error" in repo ? [] : [repo.commits])),
    { redactEmails: run.redactEmails, rules },
  );

  if (values.json) {
    const payload: AttributionPayload = {
      generatedAt: new Date().toISOString(),
      range: {
        since: run.since.toISOString(),
        until: run.until.toISOString(),
      },
      filters: run.redactEmails ? redactFilters(run.filters) : run.filters,
      repositories: results,
      totals,
    };

    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(formatReport(run.since, run.until, results, totals));
  }

  setExitCodeForFailures(collected);
}

if (import.meta.main) {
  runCli(main);
}
