import { execFile as execFileCallback } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

import { sanitizeRemoteUrl } from "./remote-url.ts";
import { errorMessage } from "./utils.ts";
import type { Commit, DateField, DiffStats } from "./types.ts";

// The fields execFile adds to the error it rejects with.
type ExecError = { killed?: unknown; stderr?: unknown; stdout?: unknown };

export const FETCH_TIMEOUT_MS = 60_000;
export const FIELD_SEP = "\x1f";
export const RECORD_SEP = "\x1e";
export const STATS_SEP = "\x1d";

const execFile = promisify(execFileCallback);

function isExecError(error: unknown): error is ExecError {
  return typeof error === "object" && error !== null;
}

function outputText(value: unknown): string {
  return typeof value === "string" || Buffer.isBuffer(value) ? value.toString() : "";
}

export async function git(
  repoPath: string,
  args: string[],
  options: { allowFailure?: boolean; timeoutMs?: number } = {},
): Promise<string> {
  try {
    const result = await execFile("git", ["-C", repoPath, ...args], {
      encoding: "utf8",
      maxBuffer: 50 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
      },
      ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
    });

    return result.stdout;
  } catch (error) {
    const failure: ExecError = isExecError(error) ? error : {};
    const stdout = outputText(failure.stdout);

    if (options.allowFailure) {
      return stdout;
    }

    const stderr = outputText(failure.stderr);
    const timedOut =
      options.timeoutMs !== undefined && failure.killed === true
        ? `timed out after ${options.timeoutMs / 1000} seconds\n`
        : "";

    throw new Error(`git -C ${repoPath} ${args.join(" ")} failed\n${timedOut}${stderr || stdout}`, { cause: error });
  }
}

// Runs git fetch and returns a warning instead of throwing, so the report is
// still built from local data when the fetch fails.
export async function fetchRepo(repoPath: string): Promise<string | undefined> {
  try {
    await git(repoPath, ["fetch", "--all", "--prune"], {
      timeoutMs: FETCH_TIMEOUT_MS,
    });

    return undefined;
  } catch (error) {
    const detail = errorMessage(error)
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .find(Boolean);

    return `git fetch failed: ${detail || "no error output"}`;
  }
}

export async function getRepoRoot(repoPath: string): Promise<string> {
  if (!existsSync(repoPath)) {
    throw new Error(`Repository path does not exist: ${repoPath}`);
  }

  return (await git(repoPath, ["rev-parse", "--show-toplevel"])).trim();
}

export async function getRemoteUrl(repoPath: string): Promise<string | undefined> {
  const remote = await git(repoPath, ["config", "--get", "remote.origin.url"], {
    allowFailure: true,
  });

  const url = remote.trim();
  return url ? sanitizeRemoteUrl(url) : undefined;
}

// Parses git log --numstat lines, "<added>\t<deleted>\t<path>". A binary file
// has "-" for both counts. It counts as a file with zero lines.
export function parseNumstat(text: string): DiffStats {
  const stats: DiffStats = { deletions: 0, filesChanged: 0, insertions: 0 };

  for (const line of text.split("\n")) {
    const match = /^(\d+|-)\t(\d+|-)\t\S/.exec(line);
    if (!match) continue;

    stats.filesChanged += 1;
    stats.insertions += match[1] === "-" ? 0 : Number(match[1]);
    stats.deletions += match[2] === "-" ? 0 : Number(match[2]);
  }

  return stats;
}

export function sumDiffStats(items: readonly DiffStats[]): DiffStats {
  return items.reduce<DiffStats>(
    (sum, item) => ({
      deletions: sum.deletions + item.deletions,
      filesChanged: sum.filesChanged + item.filesChanged,
      insertions: sum.insertions + item.insertions,
    }),
    { deletions: 0, filesChanged: 0, insertions: 0 },
  );
}

// The totals of the commits that carry diff statistics. A file that several
// commits change counts once per commit.
export function commitsDiffStats(commits: readonly Commit[]): DiffStats {
  return sumDiffStats(
    commits.map((commit) => ({
      deletions: commit.deletions ?? 0,
      filesChanged: commit.filesChanged ?? 0,
      insertions: commit.insertions ?? 0,
    })),
  );
}

// "+120 -30, 4 files"
export function formatDiffStats(stats: DiffStats): string {
  return `+${stats.insertions} -${stats.deletions}, ${stats.filesChanged} ${stats.filesChanged === 1 ? "file" : "files"}`;
}

function parseRecord(record: string, includeBodies: boolean): Commit {
  const parts = record.split(FIELD_SEP);
  const [hash = "", shortHash = "", authorName = "", authorEmail = "", date = "", subject = "", ...bodyParts] = parts;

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
}

// With includeStats, each record starts with RECORD_SEP and its fields end at
// STATS_SEP. Git prints the --numstat lines after that, before the next record.
// Without it, each record ends with RECORD_SEP.
export function parseGitLog(output: string, includeBodies: boolean, includeStats = false): Commit[] {
  return output
    .split(RECORD_SEP)
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      if (!includeStats) return parseRecord(record, includeBodies);

      const split = record.indexOf(STATS_SEP);
      const commit = parseRecord(split === -1 ? record : record.slice(0, split), includeBodies);
      const stats = parseNumstat(split === -1 ? "" : record.slice(split + 1));

      return { ...commit, ...stats };
    })
    .filter((commit) => commit.hash);
}

// Without --since and --until, Git returns the newest maxCommits + 1 commits in
// any date. Keep the ones whose author date is in the range, oldest first. Git
// cut older commits when it hit the limit, and one of them may be in the range
// unless the oldest commit it read was authored before the range starts.
function limitToAuthorDates(
  commits: Commit[],
  options: { since: Date; until: Date; maxCommits: number },
): { commits: Commit[]; truncated: boolean } {
  const hitLimit = commits.length > options.maxCommits;
  const read = hitLimit ? commits.slice(1) : commits;
  const since = options.since.getTime();
  const until = options.until.getTime();

  const inRange = read
    .map((entry) => ({ entry, time: Date.parse(entry.date) }))
    .filter(({ time }) => time >= since && time <= until)
    .sort((a, b) => a.time - b.time)
    .map(({ entry }) => entry);

  const oldest = commits[0];
  return { commits: inRange, truncated: hitLimit && oldest !== undefined && Date.parse(oldest.date) >= since };
}

export async function readCommits(options: {
  repoPath: string;
  since: Date;
  until: Date;
  author?: string;
  includeMergeCommits: boolean;
  allBranches: boolean;
  includeBodies: boolean;
  includeStats?: boolean;
  maxCommits: number;
  dateField?: DateField;
}): Promise<{ commits: Commit[]; truncated: boolean }> {
  const byAuthorDate = options.dateField === "author";
  const dateFormat = byAuthorDate ? "%aI" : "%cI";

  const fields = options.includeBodies
    ? ["%H", "%h", "%an", "%ae", dateFormat, "%s", "%b"]
    : ["%H", "%h", "%an", "%ae", dateFormat, "%s"];

  const includeStats = options.includeStats ?? false;
  const prettyFormat = includeStats ? `format:%x1e${fields.join("%x1f")}%x1d` : `format:${fields.join("%x1f")}%x1e`;

  const args = [
    "log",
    // Git filters on the committer date only, so an author date range is applied after the read.
    ...(byAuthorDate ? [] : [`--since=${options.since.toISOString()}`, `--until=${options.until.toISOString()}`]),
    // Git applies --max-count before --reverse, so it keeps the newest commits. Ask for one extra to detect that older commits were cut.
    `--max-count=${options.maxCommits + 1}`,
    `--pretty=${prettyFormat}`,
    "--reverse",
  ];

  // Git prints no diff for a merge commit, so a merge has zero changed files.
  if (includeStats) {
    args.push("--numstat");
  }

  if (!options.includeMergeCommits) {
    args.push("--no-merges");
  }

  if (options.allBranches) {
    args.push("--branches", "--remotes");
  }

  if (options.author?.trim()) {
    args.push("--extended-regexp", "--regexp-ignore-case", `--author=${options.author.trim()}`);
  }

  const output = await git(options.repoPath, args);
  const commits = parseGitLog(output, options.includeBodies, includeStats);

  if (byAuthorDate) {
    return limitToAuthorDates(commits, options);
  }

  if (commits.length <= options.maxCommits) {
    return { commits, truncated: false };
  }

  // The output is oldest first, so the extra commit is the first one.
  return { commits: commits.slice(1), truncated: true };
}

export function truncationMessage(shown: number): string {
  return `Showing the ${shown} most recent commits. Raise --max to see more.`;
}
