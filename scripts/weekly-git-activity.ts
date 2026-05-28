#!/usr/bin/env node

import { execFile as execFileCallback } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";

import { Commit, Config, Payload, Repo, RepoInput, RepoResult } from "./types";

const execFile = promisify(execFileCallback);

const FIELD_SEP = "\x1f";
const RECORD_SEP = "\x1e";
const DAY_MS = 24 * 60 * 60 * 1000;

function showHelp() {
  console.log(`
Usage:
  npm run weekly -- [options]

Options:
  -c, --config <path>          Path to config JSON. Defaults to ./weekly-git-agent-setup.json
  -d, --days <number>          Number of trailing days. Defaults to config.defaultDays or 7
      --since <date>           Start date/time. Example: 2026-05-20 or 2026-05-20T00:00:00Z
      --until <date>           End date/time. Defaults to now
  -a, --author <regex>         Git author regex. Example: "me@example.com|My Name"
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
  npm run weekly -- --since 2026-05-20 --until 2026-05-27
  npm run weekly -- --repos my-frontend-app,my-backend-api
  npm run weekly -- --days 7 --fetch
`);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function escapeRegex(value: string): string {
  return value.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&");
}

function normalizeAuthorFilter(
  value: Config["defaultAuthor"],
): string | undefined {
  if (typeof value === "string") {
    return value.trim() || undefined;
  }

  if (!Array.isArray(value)) {
    return undefined;
  }

  const authors = value
    .map((author) => (typeof author === "string" ? author.trim() : ""))
    .filter(Boolean)
    .map(escapeRegex);

  return authors.length ? authors.join("\\|") : undefined;
}

function expandPath(input: string): string {
  return path.resolve(input.replace(/^~(?=$|\/|\\)/, os.homedir()));
}

function parseDate(value: string, label: string): Date {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ${label} date: ${value}`);
  }

  return date;
}

function loadConfig(configPath: string): Config {
  if (!existsSync(configPath)) {
    throw new Error(`Config file not found: ${configPath}`);
  }

  const raw = JSON.parse(readFileSync(configPath, "utf8"));

  if (!Array.isArray(raw.repositories)) {
    throw new Error(`Config file must contain a "repositories" array.`);
  }

  return raw as Config;
}

function normalizeRepo(repo: RepoInput): Repo {
  if (typeof repo === "string") {
    const repoPath = expandPath(repo);

    return {
      name: path.basename(repoPath),
      path: repoPath,
    };
  }

  const repoPath = expandPath(repo.path);

  return {
    name: repo.name || path.basename(repoPath),
    path: repoPath,
    ...(repo.author !== undefined ? { author: repo.author } : {}),
    ...(repo.includeMergeCommits !== undefined
      ? { includeMergeCommits: repo.includeMergeCommits }
      : {}),
    ...(repo.allBranches !== undefined
      ? { allBranches: repo.allBranches }
      : {}),
  };
}

async function git(
  repoPath: string,
  args: string[],
  allowFailure = false,
): Promise<string> {
  try {
    const result = await execFile("git", ["-C", repoPath, ...args], {
      encoding: "utf8",
      maxBuffer: 50 * 1024 * 1024,
    });

    return result.stdout;
  } catch (error: any) {
    if (allowFailure) {
      return error?.stdout || "";
    }

    const stderr = error?.stderr ? String(error.stderr) : "";
    const stdout = error?.stdout ? String(error.stdout) : "";

    throw new Error(
      `git -C ${repoPath} ${args.join(" ")} failed\n${stderr || stdout}`,
    );
  }
}

async function getRepoRoot(repoPath: string): Promise<string> {
  if (!existsSync(repoPath)) {
    throw new Error(`Repository path does not exist: ${repoPath}`);
  }

  return (await git(repoPath, ["rev-parse", "--show-toplevel"])).trim();
}

async function getRemoteUrl(repoPath: string): Promise<string | undefined> {
  const remote = await git(
    repoPath,
    ["config", "--get", "remote.origin.url"],
    true,
  );

  return remote.trim() || undefined;
}

function parseGitLog(output: string, includeBodies: boolean): Commit[] {
  return output
    .split(RECORD_SEP)
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const parts = record.split(FIELD_SEP);

      const [
        hash = "",
        shortHash = "",
        authorName = "",
        authorEmail = "",
        date = "",
        subject = "",
        ...bodyParts
      ] = parts;

      const commit: Commit = {
        hash,
        shortHash,
        authorName,
        authorEmail,
        date,
        subject,
      };

      if (includeBodies) {
        const body = bodyParts.join(FIELD_SEP).trim();

        if (body) {
          commit.body = body;
        }
      }

      return commit;
    })
    .filter((commit) => commit.hash);
}

async function readCommits(options: {
  repoPath: string;
  since: Date;
  until: Date;
  author?: string;
  includeMergeCommits: boolean;
  allBranches: boolean;
  includeBodies: boolean;
  maxCommits: number;
}): Promise<Commit[]> {
  const fields = options.includeBodies
    ? ["%H", "%h", "%an", "%ae", "%cI", "%s", "%b"]
    : ["%H", "%h", "%an", "%ae", "%cI", "%s"];

  const prettyFormat = `format:${fields.join("%x1f")}%x1e`;

  const args = [
    "log",
    `--since=${options.since.toISOString()}`,
    `--until=${options.until.toISOString()}`,
    `--max-count=${options.maxCommits}`,
    `--pretty=${prettyFormat}`,
    "--reverse",
  ];

  if (!options.includeMergeCommits) {
    args.push("--no-merges");
  }

  if (options.allBranches) {
    args.push("--all");
  }

  if (options.author?.trim()) {
    args.push(`--author=${options.author.trim()}`);
  }

  const output = await git(options.repoPath, args);
  return parseGitLog(output, options.includeBodies);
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

  const configPath = expandPath(
    asString(values.config) ||
      process.env.WEEKLY_GIT_CONFIG ||
      "./weekly-git-agent-setup.json",
  );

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

  const requestedRepos = asString(values.repos)
    ?.split(",")
    .map((name) => name.trim())
    .filter(Boolean);

  const requestedRepoSet = requestedRepos?.length
    ? new Set(requestedRepos)
    : undefined;

  const author =
    asString(values.author) || normalizeAuthorFilter(config.defaultAuthor);

  const includeMergeCommits =
    asBoolean(values["include-merges"]) || config.includeMergeCommits === true;

  const allBranches = asBoolean(values["current-branch"])
    ? false
    : config.allBranches !== false;

  const includeBodies = asBoolean(values.bodies);
  const shouldFetch = asBoolean(values.fetch);
  const outputJson = asBoolean(values.json);

  const maxCommits = Number(asString(values.max) ?? 500);

  const repos = config.repositories
    .map(normalizeRepo)
    .filter((repo) => !requestedRepoSet || requestedRepoSet.has(repo.name));

  if (!repos.length) {
    throw new Error(
      requestedRepoSet
        ? `No configured repositories matched: ${[...requestedRepoSet].join(
            ", ",
          )}`
        : "No repositories configured.",
    );
  }

  const results: RepoResult[] = [];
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
