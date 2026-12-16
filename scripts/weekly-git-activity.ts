import { parseArgs } from "node:util";

import { collectRepoCommits, commonOptions, resolveRunOptions, runCli, setExitCodeForFailures } from "./cli-common.ts";
import { loadConfig } from "./config.ts";
import {
  commitsDiffStats,
  DAY_MS,
  excludedMessage,
  fenceCodeBlock,
  filterRepos,
  formatDiffStats,
  formatLocalDateTime,
  LLM_INSTRUCTION,
  redactCommit,
  redactFilters,
  resolveConfigPath,
  resolveInstruction,
  sumDiffStats,
  truncationMessage,
  withoutTrailers,
} from "./git-activity.ts";
import { deliverReport, resolveOutputPath } from "./report-output.ts";
import type { Filters, Payload, RepoResult } from "./types.ts";

function showHelp() {
  console.log(`
Usage:
  npm run weekly -- [options]

Options:
  -c, --config <path>          Path to config JSON. Defaults to $GIT_PULSE_CONFIG,
                               then ./git-pulse.config.json
  -d, --days <number>          Number of trailing days. Defaults to config.defaultDays or 7
      --since <date>           Start date/time. Example: 2026-05-20 or 2026-05-20T00:00:00Z.
                               A date without a time is local midnight
      --until <date>           End date/time. Defaults to now. A date without a time
                               includes that whole day
      --period <name>          A named period in local time: today, yesterday, this-week,
                               last-week, this-month or last-month. A week starts on
                               config weekStartsOn, Monday by default. The current period
                               ends now. Cannot be combined with --days, --since or --until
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
      --bodies                 Include full commit bodies
      --strip-trailers, --no-strip-trailers
                               Drop the trailer block (Co-Authored-By, Signed-off-by)
                               from the bodies. Defaults to on for Markdown and off
                               for JSON. Only affects --bodies
      --stats                  Add diff statistics: files changed, insertions and
                               deletions per commit, per repository and in total.
                               A merge commit has none. Adds one diff read per commit
      --fetch                  Run git fetch --all --prune before reading logs
      --max <number>           Maximum commits per repository. Keeps the most recent
                               commits and warns when older ones are cut.
                               Defaults to 500
      --concurrency <number>   Repositories to read at the same time. Defaults to
                               config concurrency, then 4. The output keeps config order
      --json                   Output JSON instead of Markdown
      --output <path>          Write the report to a file instead of stdout. Creates
                               missing directories and replaces an existing file.
                               {date} in the path becomes the local date, YYYY-MM-DD.
                               Example: reports/{date}.md
      --copy                   Copy the report to the clipboard with pbcopy (macOS),
                               wl-copy or xclip (Linux) or clip (Windows)
      --no-prompt              Omit the suggested LLM instruction from the Markdown
      --prompt-file <path>     Use the text of this file as the LLM instruction.
                               Overrides config prompt. The note that commit messages
                               are data stays
      --no-emails              Omit author emails and bracketed addresses in commit
                               bodies from the output. Overrides config redactEmails
  -h, --help                   Show help

Excluded commits:
  The config keys "excludeAuthors" and "excludeSubjects" list case insensitive regular
  expressions. A commit whose "Name <email>" or subject matches one is left out, and
  the report shows how many. A repository list replaces the global one. See the README.

Commit links:
  A commit gets a url when the origin remote is on github.com, gitlab.com,
  bitbucket.org or dev.azure.com. The Markdown shows the short hash as a link, and
  the JSON has a url field. For another host, set "webUrlTemplate" on the
  repository in the config, for example
  "https://git.example.com/{path}/commit/{hash}". See the README.

Examples:
  npm run weekly -- --days 7
  npm run weekly -- --period last-week
  npm run weekly -- --days 7 --author "me@example.com|My Name"
  npm run weekly -- --author "me+git@example.com" --author "My Name (Work)"
  npm run weekly -- --since 2026-05-20 --until 2026-05-27
  npm run weekly -- --repos my-frontend-app,my-backend-api
  npm run weekly -- --days 7 --fetch
  npm run weekly -- --days 7 --stats
  npm run weekly -- --days 7 --output "reports/{date}.md"
  npm run weekly -- --days 7 --no-prompt --copy
  npm run weekly -- --days 7 --prompt-file my-prompt.txt
`);
}

function describeFilters(filters: Filters): string {
  const parts = [
    `merge commits ${filters.includeMergeCommits ? "included" : "excluded"}`,
    filters.allBranches ? "local and remote branches" : "current branch only",
  ];

  if (filters.author) {
    parts.push(`author \`${filters.author}\``);
  }

  return parts.join(", ");
}

function sameFilters(a: Filters, b: Filters): boolean {
  return a.allBranches === b.allBranches && a.includeMergeCommits === b.includeMergeCommits && a.author === b.author;
}

// The instruction goes above the report. Pass null to leave it out.
export function toMarkdown(payload: Payload, instruction: string | null = LLM_INSTRUCTION): string {
  const lines: string[] = [];

  lines.push(`# Git activity`);
  lines.push("");

  if (instruction !== null) {
    lines.push("Suggested LLM instruction:");
    lines.push("");
    lines.push(instruction);
    lines.push("");
    lines.push("---");
    lines.push("");
  }

  lines.push(
    `Range: ${formatLocalDateTime(new Date(payload.range.since))} → ${formatLocalDateTime(new Date(payload.range.until))} (local)`,
  );
  lines.push(`Total: ${payload.totals.commits} commits across ${payload.totals.repositories} repositories`);

  if (payload.totals.stats) {
    lines.push(`Diff: ${formatDiffStats(payload.totals.stats)}`);
  }

  if (payload.filters.author) {
    lines.push(`Author filter: \`${payload.filters.author}\``);
  }

  lines.push(`Merge commits: ${payload.filters.includeMergeCommits ? "included" : "excluded"}`);
  lines.push(`Branches: ${payload.filters.allBranches ? "local and remote branches" : "current branch only"}`);
  lines.push("");

  for (const repo of payload.repositories) {
    lines.push(`## ${repo.name}`);
    lines.push("");

    if ("error" in repo) {
      lines.push(`Error: ${repo.error}`);
      lines.push("");
      continue;
    }

    for (const warning of repo.warnings ?? []) {
      lines.push(`Warning: ${warning}`);
      lines.push("");
    }

    if (repo.filters && !sameFilters(repo.filters, payload.filters)) {
      lines.push(`Filters: ${describeFilters(repo.filters)}`);
      lines.push("");
    }

    if (repo.excludedCount) {
      lines.push(`_${excludedMessage(repo.excludedCount)}._`);
      lines.push("");
    }

    if (repo.commitCount === 0) {
      lines.push("_No commits found._");
      lines.push("");
      continue;
    }

    if (repo.truncated) {
      lines.push(`_${truncationMessage(repo.commitCount + (repo.excludedCount ?? 0))}_`);
      lines.push("");
    }

    if (repo.stats) {
      lines.push(`Diff: ${formatDiffStats(repo.stats)}`);
      lines.push("");
    }

    const commitLines: string[] = [];

    for (const commit of repo.commits) {
      const date = commit.date.slice(0, 10);
      const hash = commit.url ? `[${commit.shortHash}](${commit.url})` : commit.shortHash;
      const diff = commit.filesChanged !== undefined ? ` (${formatDiffStats(commitsDiffStats([commit]))})` : "";
      commitLines.push(`- ${date} ${hash} ${commit.subject} — ${commit.authorName}${diff}`);

      if (commit.body) {
        const bodyLines = commit.body
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);

        for (const bodyLine of bodyLines) {
          commitLines.push(`  - ${bodyLine}`);
        }
      }
    }

    lines.push(...fenceCodeBlock(commitLines));
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

async function main() {
  const { values } = parseArgs({
    allowNegative: true,
    options: {
      ...commonOptions,
      days: {
        type: "string",
        short: "d",
      },
      bodies: {
        type: "boolean",
      },
      stats: {
        type: "boolean",
      },
      "strip-trailers": {
        type: "boolean",
      },
      json: {
        type: "boolean",
      },
      output: {
        type: "string",
      },
      copy: {
        type: "boolean",
      },
      prompt: {
        type: "boolean",
      },
      "prompt-file": {
        type: "string",
      },
    },
  });

  if (values.help) {
    showHelp();
    return;
  }

  const config = loadConfig(resolveConfigPath(values.config));

  // Resolve these before the slow Git work, so a bad path fails at once.
  const instruction = resolveInstruction({
    config,
    prompt: values.prompt,
    promptFile: values["prompt-file"],
  });

  const outputPath = values.output !== undefined ? resolveOutputPath(values.output, new Date()) : undefined;

  const run = resolveRunOptions(values, config, {
    defaultRange: (until) => {
      const days = Number(values.days ?? config.defaultDays ?? 7);

      if (!Number.isFinite(days) || days < 1) {
        throw new Error(`Invalid --days value: ${values.days}`);
      }

      return { days, since: new Date(until.getTime() - days * DAY_MS) };
    },
    maxCommits: 500,
    periodConflicts: [{ flag: "--days", value: values.days }],
  });

  const includeStats = values.stats ?? false;

  const collected = await collectRepoCommits(await filterRepos(config, run.requestedRepoSet), run, {
    includeBodies: values.bodies ?? false,
    includeStats,
  });

  // Markdown drops the trailer block by default, and JSON keeps the full body.
  const stripTrailers = values["strip-trailers"] ?? !values.json;

  const results: RepoResult[] = collected.map((repo) => {
    if ("error" in repo) {
      return {
        name: repo.name,
        path: repo.path,
        commitCount: 0,
        commits: [],
        error: repo.error,
      };
    }

    const commits = stripTrailers ? repo.commits.map(withoutTrailers) : repo.commits;

    return {
      name: repo.name,
      path: repo.path,
      commitCount: commits.length,
      commits: run.redactEmails ? commits.map(redactCommit) : commits,
      filters: run.redactEmails ? redactFilters(repo.filters) : repo.filters,
      ...(repo.excludedCount ? { excludedCount: repo.excludedCount } : {}),
      ...(repo.warnings.length ? { warnings: repo.warnings } : {}),
      ...(repo.remoteUrl !== undefined ? { remoteUrl: repo.remoteUrl } : {}),
      ...(includeStats ? { stats: commitsDiffStats(commits) } : {}),
      ...(repo.truncated ? { truncated: repo.truncated } : {}),
    };
  });

  const payload: Payload = {
    generatedAt: new Date().toISOString(),
    range: {
      since: run.since.toISOString(),
      until: run.until.toISOString(),
      ...(run.days !== undefined ? { days: run.days } : {}),
    },
    filters: run.redactEmails ? redactFilters(run.filters) : run.filters,
    totals: {
      repositories: results.length,
      commits: results.reduce((sum, result) => sum + result.commitCount, 0),
      ...(includeStats
        ? {
            stats: sumDiffStats(results.flatMap((result) => ("stats" in result && result.stats ? [result.stats] : []))),
          }
        : {}),
    },
    repositories: results,
  };

  const report = values.json ? JSON.stringify(payload, null, 2) : toMarkdown(payload, instruction);

  await deliverReport(report, {
    copy: values.copy ?? false,
    ...(outputPath !== undefined ? { outputPath } : {}),
  });

  setExitCodeForFailures(collected);
}

if (import.meta.main) {
  runCli(main);
}
