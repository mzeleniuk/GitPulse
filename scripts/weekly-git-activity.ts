#!/usr/bin/env node

import { parseArgs } from "node:util";

import {
  asBoolean,
  assertRangeOrder,
  asString,
  DAY_MS,
  fenceCodeBlock,
  fetchRepo,
  filterRepos,
  formatLocalDateTime,
  getRemoteUrl,
  getRepoRoot,
  LLM_INSTRUCTION,
  loadConfig,
  parseDate,
  parseMaxCommits,
  readCommits,
  resolveCliAuthor,
  resolveCliToggle,
  resolveConfigPath,
  redactCommit,
  redactFilters,
  resolveFilters,
  resolveRedactEmails,
  resolveRequestedRepoSet,
  truncationMessage,
} from "./git-activity";
import { Filters, Payload, RepoResult } from "./types";

function showHelp() {
  console.log(`
Usage:
  npm run weekly -- [options]

Options:
  -c, --config <path>          Path to config JSON. Defaults to ./weekly-git-agent-setup.json
  -d, --days <number>          Number of trailing days. Defaults to config.defaultDays or 7
      --since <date>           Start date/time. Example: 2026-05-20 or 2026-05-20T00:00:00Z.
                               A date without a time is local midnight
      --until <date>           End date/time. Defaults to now. A date without a time
                               includes that whole day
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
      --fetch                  Run git fetch --all --prune before reading logs
      --max <number>           Maximum commits per repository. Keeps the most recent
                               commits and warns when older ones are cut.
                               Defaults to 500
      --json                   Output JSON instead of Markdown
      --no-emails              Omit author emails and bracketed addresses in commit
                               bodies from the output. Overrides config redactEmails
  -h, --help                   Show help

Examples:
  npm run weekly -- --days 7
  npm run weekly -- --days 7 --author "me@example.com|My Name"
  npm run weekly -- --author "me+git@example.com" --author "My Name (Work)"
  npm run weekly -- --since 2026-05-20 --until 2026-05-27
  npm run weekly -- --repos my-frontend-app,my-backend-api
  npm run weekly -- --days 7 --fetch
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
  return (
    a.allBranches === b.allBranches &&
    a.includeMergeCommits === b.includeMergeCommits &&
    a.author === b.author
  );
}

export function toMarkdown(payload: Payload): string {
  const lines: string[] = [];

  lines.push(`# Git activity`);
  lines.push("");
  lines.push("Suggested LLM instruction:");
  lines.push("");
  lines.push(LLM_INSTRUCTION);
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push(
    `Range: ${formatLocalDateTime(new Date(payload.range.since))} → ${formatLocalDateTime(new Date(payload.range.until))} (local)`,
  );
  lines.push(
    `Total: ${payload.totals.commits} commits across ${payload.totals.repositories} repositories`,
  );

  if (payload.filters.author) {
    lines.push(`Author filter: \`${payload.filters.author}\``);
  }

  lines.push(
    `Merge commits: ${
      payload.filters.includeMergeCommits ? "included" : "excluded"
    }`,
  );

  lines.push(
    `Branches: ${
      payload.filters.allBranches
        ? "local and remote branches"
        : "current branch only"
    }`,
  );

  lines.push("");

  for (const repo of payload.repositories) {
    lines.push(`## ${repo.name}`);
    lines.push("");

    if (repo.error) {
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

    if (repo.commitCount === 0) {
      lines.push("_No commits found._");
      lines.push("");
      continue;
    }

    if (repo.truncated) {
      lines.push(`_${truncationMessage(repo.commitCount)}_`);
      lines.push("");
    }

    const commitLines: string[] = [];

    for (const commit of repo.commits) {
      const date = commit.date.slice(0, 10);
      commitLines.push(
        `- ${date} ${commit.shortHash} ${commit.subject} — ${commit.authorName}`,
      );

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
      config: {
        type: "string",
        short: "c",
      },
      days: {
        type: "string",
        short: "d",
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
      bodies: {
        type: "boolean",
      },
      fetch: {
        type: "boolean",
      },
      emails: {
        type: "boolean",
      },
      json: {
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

  const sinceValue = asString(values.since);
  let days: number | undefined;
  let since: Date;

  if (sinceValue) {
    since = parseDate(sinceValue, "since");
  } else {
    days = Number(asString(values.days) ?? config.defaultDays ?? 7);

    if (!Number.isFinite(days) || days < 1) {
      throw new Error(`Invalid --days value: ${values.days}`);
    }

    since = new Date(until.getTime() - days * DAY_MS);
  }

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

  const includeBodies = asBoolean(values.bodies);
  const maxCommits = parseMaxCommits(asString(values.max), 500);
  const outputJson = asBoolean(values.json);
  const repos = filterRepos(config, requestedRepoSet);
  const results: RepoResult[] = [];
  const shouldFetch = asBoolean(values.fetch);

  let totalCommits = 0;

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
      const remoteUrl = await getRemoteUrl(repoRoot);

      const { commits, truncated } = await readCommits({
        repoPath: repoRoot,
        since,
        until,
        includeMergeCommits: filters.includeMergeCommits,
        allBranches: filters.allBranches,
        includeBodies,
        maxCommits,
        ...(filters.author !== undefined ? { author: filters.author } : {}),
      });

      totalCommits += commits.length;

      if (truncated) {
        console.error(`[${repo.name}] ${truncationMessage(commits.length)}`);
      }

      results.push({
        name: repo.name,
        path: repoRoot,
        commitCount: commits.length,
        commits: redactEmails ? commits.map(redactCommit) : commits,
        filters: redactEmails ? redactFilters(filters) : filters,
        ...(warnings.length ? { warnings } : {}),
        ...(remoteUrl !== undefined ? { remoteUrl } : {}),
        ...(truncated ? { truncated } : {}),
      });
    } catch (error: any) {
      results.push({
        name: repo.name,
        path: repo.path,
        commitCount: 0,
        commits: [],
        error: error?.message || String(error),
      });
    }
  }

  const payload: Payload = {
    generatedAt: new Date().toISOString(),
    range: {
      since: since.toISOString(),
      until: until.toISOString(),
      ...(days !== undefined ? { days } : {}),
    },
    filters: redactEmails ? redactFilters(globalFilters) : globalFilters,
    totals: {
      repositories: results.length,
      commits: totalCommits,
    },
    repositories: results,
  };

  if (outputJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(toMarkdown(payload));
  }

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
