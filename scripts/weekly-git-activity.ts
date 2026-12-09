#!/usr/bin/env node

import { parseArgs } from "node:util";

import {
  asBoolean,
  asString,
  DAY_MS,
  filterRepos,
  getRemoteUrl,
  getRepoRoot,
  git,
  loadConfig,
  normalizeAuthorFilter,
  parseDate,
  readCommits,
  resolveCliAuthor,
  resolveConfigPath,
  resolveRequestedRepoSet,
} from "./git-activity";
import { Payload, RepoResult } from "./types";

function showHelp() {
  console.log(`
Usage:
  npm run weekly -- [options]

Options:
  -c, --config <path>          Path to config JSON. Defaults to ./weekly-git-agent-setup.json
  -d, --days <number>          Number of trailing days. Defaults to config.defaultDays or 7
      --since <date>           Start date/time. Example: 2026-05-20 or 2026-05-20T00:00:00Z
      --until <date>           End date/time. Defaults to now
  -a, --author <regex>         Author filter, case insensitive extended regex.
                               Example: "me@example.com|My Name"
                               Repeat the option to match literal names or emails.
  -r, --repos <names>          Comma-separated repo names to include. Example: app,api
      --include-merges         Include merge commits
      --current-branch         Only inspect the current checked-out branch
      --bodies                 Include full commit bodies
      --fetch                  Run git fetch --all --prune before reading logs
      --json                   Output JSON instead of Markdown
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

function toMarkdown(payload: Payload): string {
  const lines: string[] = [];

  lines.push(`# Git activity`);
  lines.push("");
  lines.push(`Range: ${payload.range.since} → ${payload.range.until}`);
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
      payload.filters.allBranches ? "all local refs" : "current branch only"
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

    if (repo.commitCount === 0) {
      lines.push("_No commits found._");
      lines.push("");
      continue;
    }

    for (const commit of repo.commits) {
      const date = commit.date.slice(0, 10);
      lines.push(
        `- ${date} \`${commit.shortHash}\` ${commit.subject} — ${commit.authorName}`,
      );

      if (commit.body) {
        const bodyLines = commit.body
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);

        for (const bodyLine of bodyLines) {
          lines.push(`  - ${bodyLine}`);
        }
      }
    }

    lines.push("");
  }

  lines.push("---");
  lines.push("");
  lines.push("Suggested LLM instruction:");
  lines.push("");
  lines.push(
    "Summarize the work above into a short weekly update. Group related commits into themes. Focus on completed work, user-visible changes, bug fixes, refactoring, and infrastructure improvements. Do not invent anything not supported by the commits.",
  );

  return lines.join("\n");
}

async function main() {
  const { values } = parseArgs({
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
      "include-merges": {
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
    ? parseDate(asString(values.until)!, "until")
    : new Date();

  const days = Number(asString(values.days) ?? config.defaultDays ?? 7);

  if (!Number.isFinite(days) || days < 1) {
    throw new Error(`Invalid --days value: ${values.days}`);
  }

  const since = asString(values.since)
    ? parseDate(asString(values.since)!, "since")
    : new Date(until.getTime() - days * DAY_MS);

  const requestedRepoSet = resolveRequestedRepoSet(asString(values.repos));

  const author =
    resolveCliAuthor(values.author) ||
    normalizeAuthorFilter(config.defaultAuthor);

  const includeMergeCommits =
    asBoolean(values["include-merges"]) || config.includeMergeCommits === true;

  const allBranches = asBoolean(values["current-branch"])
    ? false
    : config.allBranches !== false;

  const includeBodies = asBoolean(values.bodies);
  const maxCommits = Number(asString(values.max) ?? 500);
  const outputJson = asBoolean(values.json);
  const repos = filterRepos(config, requestedRepoSet);
  const results: RepoResult[] = [];
  const shouldFetch = asBoolean(values.fetch);

  let totalCommits = 0;

  for (const repo of repos) {
    try {
      const repoRoot = await getRepoRoot(repo.path);

      if (shouldFetch) {
        console.error(`[${repo.name}] Fetching...`);
        await git(repoRoot, ["fetch", "--all", "--prune"], true);
      }

      const repoAuthor = author || repo.author;
      const repoIncludeMergeCommits =
        repo.includeMergeCommits || includeMergeCommits;
      const repoAllBranches = repo.allBranches || allBranches;
      const remoteUrl = await getRemoteUrl(repoRoot);

      const commits = await readCommits({
        repoPath: repoRoot,
        since,
        until,
        includeMergeCommits: repoIncludeMergeCommits,
        allBranches: repoAllBranches,
        includeBodies,
        maxCommits,
        ...(repoAuthor !== undefined ? { author: repoAuthor } : {}),
      });

      totalCommits += commits.length;

      results.push({
        name: repo.name,
        path: repoRoot,
        commitCount: commits.length,
        commits,
        ...(remoteUrl !== undefined ? { remoteUrl } : {}),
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
      days,
    },
    filters: {
      includeMergeCommits,
      allBranches,
      ...(author !== undefined ? { author } : {}),
    },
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
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
