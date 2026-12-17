import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Keep the developer's Git config and locale out of every test process,
// including the CLI scripts that the tests spawn. Each test file runs in its
// own process. LC_ALL=C keeps Git error messages in English.
process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.LC_ALL = "C";

const tempDirs: string[] = [];

process.on("exit", () => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

export type Identity = { email: string; name: string };

export const DEFAULT_IDENTITY: Identity = {
  email: "runner@example.com",
  name: "Test Runner",
};

// The path is resolved because Git prints resolved paths, and os.tmpdir() is a
// symlink on macOS.
export function createTempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "gitpulse-test-")));

  tempDirs.push(dir);
  return dir;
}

// Runs git inside a test repository. The identity and signing settings come
// from -c flags, and the identity and dates also go through the environment,
// so the result does not depend on the developer's Git config.
export function runGit(
  cwd: string,
  args: string[],
  options: { committerDate?: string; date?: string; identity?: Identity; input?: string } = {},
): string {
  const identity = options.identity ?? DEFAULT_IDENTITY;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_AUTHOR_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
  };

  if (options.date !== undefined) {
    env.GIT_AUTHOR_DATE = options.date;
    env.GIT_COMMITTER_DATE = options.date;
  }

  if (options.committerDate !== undefined) {
    env.GIT_COMMITTER_DATE = options.committerDate;
  }

  return execFileSync(
    "git",
    [
      "-c",
      `user.name=${identity.name}`,
      "-c",
      `user.email=${identity.email}`,
      "-c",
      "commit.gpgsign=false",
      "-c",
      "tag.gpgsign=false",
      "-C",
      cwd,
      ...args,
    ],
    {
      encoding: "utf8",
      env,
      stdio: ["pipe", "pipe", "pipe"],
      ...(options.input !== undefined ? { input: options.input } : {}),
    },
  );
}

export function initRepo(options: { bare?: boolean } = {}): string {
  const dir = createTempDir();
  runGit(dir, ["init", "--quiet", "--initial-branch=main", ...(options.bare ? ["--bare"] : [])]);

  return dir;
}

// Makes an empty commit. The message can have a body, and a "#" line in it is
// kept as written.
// date sets the author and committer dates. committerDate overrides the committer date.
export function commit(
  repo: string,
  message: string,
  options: { committerDate?: string; date: string; identity?: Identity },
): string {
  runGit(repo, ["commit", "--quiet", "--allow-empty", "--cleanup=whitespace", "--file=-"], {
    ...options,
    input: message,
  });

  return runGit(repo, ["rev-parse", "HEAD"]).trim();
}

export function merge(
  repo: string,
  branch: string,
  message: string,
  options: { date: string; identity?: Identity },
): void {
  runGit(repo, ["merge", "--quiet", "--no-ff", "-m", message, branch], options);
}
