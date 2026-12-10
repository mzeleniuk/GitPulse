import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  fetchRepo,
  FETCH_TIMEOUT_MS,
  getRemoteUrl,
  getRepoRoot,
  git,
} from "../scripts/git-activity";
import { commit, createTempDir, initRepo, runGit } from "./helpers/git-repo";

const DATE = "2026-05-01T10:00:00+00:00";

test("git returns stdout", async () => {
  const repo = initRepo();
  const hash = commit(repo, "First", { date: DATE });

  assert.equal((await git(repo, ["rev-parse", "HEAD"])).trim(), hash);
});

test("git throws with the command and the Git error output", async () => {
  const repo = initRepo();

  await assert.rejects(
    git(repo, ["rev-parse", "--verify", "missing-ref"]),
    (error: Error) => {
      assert.match(error.message, /rev-parse --verify missing-ref failed/);
      assert.match(error.message, /fatal|Needed a single revision/i);
      return true;
    },
  );
});

test("git with allowFailure returns the output instead of throwing", async () => {
  const repo = initRepo();

  assert.equal(
    await git(repo, ["config", "--get", "remote.origin.url"], {
      allowFailure: true,
    }),
    "",
  );
});

test("git never waits for a credential prompt or takes optional locks", async () => {
  const repo = initRepo();

  // A shell alias prints the environment that Git passes to its children.
  const output = await git(repo, ["-c", "alias.show-env=!env", "show-env"]);
  const lines = output.split("\n");

  assert.ok(lines.includes("GIT_TERMINAL_PROMPT=0"));
  assert.ok(lines.includes("GIT_OPTIONAL_LOCKS=0"));
});

test("git stops a command that runs past its timeout", async () => {
  const repo = initRepo();

  await assert.rejects(
    git(repo, ["-c", "alias.slow=!sleep 3", "slow"], { timeoutMs: 100 }),
    /timed out after 0\.1 seconds/,
  );
});

test("the fetch timeout is 60 seconds", () => {
  assert.equal(FETCH_TIMEOUT_MS, 60_000);
});

test("getRepoRoot returns the top level from a subdirectory", async () => {
  const repo = initRepo();
  const subdirectory = path.join(repo, "src", "deep");

  mkdirSync(subdirectory, { recursive: true });
  assert.equal(await getRepoRoot(subdirectory), repo);
});

test("getRepoRoot rejects a missing path", async () => {
  const missing = path.join(createTempDir(), "missing");

  await assert.rejects(getRepoRoot(missing), {
    message: `Repository path does not exist: ${missing}`,
  });
});

test("getRepoRoot rejects a directory that is not a repository", async () => {
  await assert.rejects(getRepoRoot(createTempDir()), /not a git repository/i);
});

test("getRemoteUrl is undefined without an origin", async () => {
  assert.equal(await getRemoteUrl(initRepo()), undefined);
});

test("getRemoteUrl returns the origin URL", async () => {
  const repo = initRepo();

  runGit(repo, ["remote", "add", "origin", "git@github.com:org/repo.git"]);
  assert.equal(await getRemoteUrl(repo), "git@github.com:org/repo.git");
});

test("getRemoteUrl removes credentials embedded in the origin URL", async () => {
  const repo = initRepo();

  runGit(repo, [
    "remote",
    "add",
    "origin",
    "https://user:ghp_secret@github.com/org/repo.git",
  ]);

  const url = await getRemoteUrl(repo);

  assert.equal(url, "https://github.com/org/repo.git");
  assert.equal(url?.includes("ghp_secret"), false);
});

test("fetchRepo has nothing to report when there is no remote", async () => {
  assert.equal(await fetchRepo(initRepo()), undefined);
});

test("fetchRepo fetches from a reachable remote", async () => {
  const origin = initRepo({ bare: true });
  const work = initRepo();

  commit(work, "Shared work", { date: DATE });
  runGit(work, ["remote", "add", "origin", origin]);
  runGit(work, ["push", "--quiet", "origin", "main"]);

  const clone = createTempDir();

  runGit(clone, ["clone", "--quiet", origin, "."]);
  commit(work, "Newer work", { date: "2026-05-02T10:00:00+00:00" });
  runGit(work, ["push", "--quiet", "origin", "main"]);

  assert.equal(await fetchRepo(clone), undefined);
  assert.equal(
    runGit(clone, ["log", "--format=%s", "origin/main"]).trim(),
    "Newer work\nShared work",
  );
});

test("fetchRepo returns a warning for an unreachable remote and does not throw", async () => {
  const repo = initRepo();
  const missingRemote = path.join(createTempDir(), "gone.git");

  commit(repo, "Local work", { date: DATE });
  runGit(repo, ["remote", "add", "origin", `file://${missingRemote}`]);

  const warning = await fetchRepo(repo);

  assert.match(warning ?? "", /^git fetch failed: \S/);
  assert.match(warning ?? "", /does not appear to be a git repository/);
});
