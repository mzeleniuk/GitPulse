import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

import { initRepo, runGit } from "./helpers/git-repo.ts";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const HOOKS = ["pre-commit", "pre-push"];

// Creates a repository that uses the project hooks through core.hooksPath.
// It has no node_modules, so only the checks that run before the tools can pass.
function repoWithHooks(): string {
  const repo = initRepo();

  mkdirSync(path.join(repo, ".githooks"));

  for (const hook of HOOKS) {
    copyFileSync(path.join(PROJECT_ROOT, ".githooks", hook), path.join(repo, ".githooks", hook));
  }

  runGit(repo, ["add", "--chmod=+x", ".githooks"]);
  runGit(repo, ["config", "core.hooksPath", ".githooks"]);
  runGit(repo, ["commit", "--quiet", "--no-verify", "-m", "Add hooks"]);

  return repo;
}

function runHook(repo: string, hook: string, input = ""): { status: number | null; stderr: string } {
  const result = spawnSync(path.join(repo, ".githooks", hook), [], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
    input,
  });

  return { status: result.status, stderr: result.stderr };
}

describe("git hooks", () => {
  test("the hook files are executable", () => {
    for (const hook of HOOKS) {
      assert.ok(statSync(path.join(PROJECT_ROOT, ".githooks", hook)).mode & 0o100, `${hook} is not executable`);
    }
  });

  test("pre-commit lets an empty commit through", () => {
    const repo = repoWithHooks();
    assert.deepEqual(runHook(repo, "pre-commit"), { status: 0, stderr: "" });
  });

  test("pre-commit blocks a staged git-pulse.config.json", () => {
    const repo = repoWithHooks();

    writeFileSync(path.join(repo, "git-pulse.config.json"), "{}\n");
    runGit(repo, ["add", "git-pulse.config.json"]);

    const result = runHook(repo, "pre-commit");

    assert.equal(result.status, 1);
    assert.match(result.stderr, /git-pulse\.config\.json is the private config/);
    assert.throws(() => runGit(repo, ["commit", "--quiet", "-m", "Add config"]));
  });

  test("pre-commit blocks the private config in a subdirectory", () => {
    const repo = repoWithHooks();

    mkdirSync(path.join(repo, "nested"));
    writeFileSync(path.join(repo, "nested", "git-pulse.config.json"), "{}\n");
    runGit(repo, ["add", "nested"]);

    assert.equal(runHook(repo, "pre-commit").status, 1);
  });

  test("pre-push ignores a push that only deletes a branch", () => {
    const repo = repoWithHooks();
    const zeros = "0".repeat(40);
    const sha = runGit(repo, ["rev-parse", "HEAD"]).trim();

    assert.deepEqual(runHook(repo, "pre-push", `(delete) ${zeros} refs/heads/old ${sha}\n`), {
      status: 0,
      stderr: "",
    });
  });

  test("pre-push stops a push of a commit when the dependencies are missing", () => {
    const repo = repoWithHooks();
    const sha = runGit(repo, ["rev-parse", "HEAD"]).trim();

    const result = runHook(repo, "pre-push", `refs/heads/main ${sha} refs/heads/main ${"0".repeat(40)}\n`);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /npm ci/);
  });
});

describe("install-hooks script", () => {
  // The script has no imports besides utils.ts, so a copy in a temporary
  // project runs against that project's repository.
  function runInstall(repo: string): { status: number | null; stdout: string } {
    mkdirSync(path.join(repo, "scripts"), { recursive: true });
    copyFileSync(
      path.join(PROJECT_ROOT, "scripts", "install-hooks.ts"),
      path.join(repo, "scripts", "install-hooks.ts"),
    );
    copyFileSync(path.join(PROJECT_ROOT, "scripts", "utils.ts"), path.join(repo, "scripts", "utils.ts"));

    const result = spawnSync(process.execPath, [path.join(repo, "scripts", "install-hooks.ts")], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
    });

    return { status: result.status, stdout: result.stdout };
  }

  test("sets core.hooksPath to .githooks", () => {
    const repo = initRepo();
    const result = runInstall(repo);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /Git hooks installed/);
    assert.equal(runGit(repo, ["config", "core.hooksPath"]).trim(), ".githooks");
  });

  test("changes nothing outside a Git work tree root", () => {
    const repo = initRepo();
    const project = path.join(repo, "sub");

    const result = runInstall(project);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /not the root of a Git work tree/);
    assert.throws(() => runGit(repo, ["config", "core.hooksPath"]));
  });
});
