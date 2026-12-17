import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { discoverRepoPaths, expandRepos, filterRepos } from "../scripts/repo-discovery.ts";
import { createTempDir, runGit } from "./helpers/git-repo.ts";

function makeRepo(parent: string, ...segments: string[]): string {
  const dir = path.join(parent, ...segments);

  mkdirSync(dir, { recursive: true });
  runGit(dir, ["init", "--quiet", "--initial-branch=main"]);

  return dir;
}

function makeDir(parent: string, ...segments: string[]): string {
  const dir = path.join(parent, ...segments);

  mkdirSync(dir, { recursive: true });
  return dir;
}

function relative(root: string, found: { path: string }[]): string[] {
  return found.map((repo) => path.relative(root, repo.path));
}

// Three repositories and one plain directory, as in the plan.
function threeRepos(): string {
  const root = createTempDir();

  makeRepo(root, "app");
  makeRepo(root, "api");
  makeRepo(root, "web");
  makeDir(root, "notes");

  return root;
}

test("a scan entry yields every repository and skips a plain directory", async () => {
  const root = threeRepos();
  const repos = await expandRepos({ repositories: [{ scan: root }] });

  assert.deepEqual(
    repos.map((repo) => repo.name),
    ["api", "app", "web"],
  );
  assert.deepEqual(
    repos.map((repo) => repo.path),
    ["api", "app", "web"].map((name) => path.join(root, name)),
  );
});

test("a scan depth of 1 reads only the children of the scan directory", async () => {
  const root = threeRepos();

  makeRepo(root, "group", "deep");

  assert.deepEqual(relative(root, await discoverRepoPaths({ scan: root, depth: 1 })), ["api", "app", "web"]);
});

test("the default depth is 2", async () => {
  const root = createTempDir();

  makeRepo(root, "one");
  makeRepo(root, "group", "two");
  makeRepo(root, "group", "deeper", "three");

  assert.deepEqual(relative(root, await discoverRepoPaths({ scan: root })), ["group/two", "one"]);
  assert.deepEqual(relative(root, await discoverRepoPaths({ scan: root, depth: 3 })), [
    "group/deeper/three",
    "group/two",
    "one",
  ]);
});

test("a .git file counts, as in a linked worktree", async () => {
  const root = createTempDir();
  const main = makeRepo(root, "main");

  runGit(main, ["commit", "--quiet", "--allow-empty", "-m", "first"]);
  runGit(main, ["worktree", "add", "--quiet", path.join(root, "linked")]);

  assert.deepEqual(relative(root, await discoverRepoPaths({ scan: root })), ["linked", "main"]);
});

test("the scan skips node_modules, hidden directories and symbolic links", async () => {
  const root = createTempDir();
  const outside = makeRepo(createTempDir(), "outside");

  makeRepo(root, "app");
  makeRepo(root, "node_modules", "dep");
  makeRepo(root, ".cache", "tool");
  symlinkSync(outside, path.join(root, "link"));

  assert.deepEqual(relative(root, await discoverRepoPaths({ scan: root })), ["app"]);
});

test("the scan does not enter a repository", async () => {
  const root = createTempDir();
  const outer = makeRepo(root, "outer");

  makeRepo(outer, "vendor", "inner");

  assert.deepEqual(relative(root, await discoverRepoPaths({ scan: root })), ["outer"]);
});

test("the scan lists the scan directory when it is a repository", async () => {
  const root = makeRepo(createTempDir(), "solo");
  assert.deepEqual(await discoverRepoPaths({ scan: root }), [{ path: root, relativePath: "" }]);
});

test("exclude matches a directory name or a path under the scan directory", async () => {
  const root = createTempDir();

  makeRepo(root, "app");
  makeRepo(root, "archive", "old");
  makeRepo(root, "work", "keep");
  makeRepo(root, "work", "drop");
  makeRepo(root, "other", "drop");

  const found = await discoverRepoPaths({ scan: root, exclude: ["archive", "work/drop"] });

  assert.deepEqual(relative(root, found), ["app", "other/drop", "work/keep"]);
});

test("a name in exclude also skips a repository with that name", async () => {
  const root = threeRepos();
  const found = await discoverRepoPaths({ scan: root, exclude: ["web"] });

  assert.deepEqual(relative(root, found), ["api", "app"]);
});

test("a scan of a missing directory fails and names it", async () => {
  const missing = path.join(createTempDir(), "missing");

  await assert.rejects(expandRepos({ repositories: [{ scan: missing }] }), (error) => {
    assert.ok(error instanceof Error);
    assert.ok(error.message.startsWith(`Cannot scan ${missing} for repositories: `));
    return true;
  });
});

test("a scan entry expands ~ to the home directory", async () => {
  await assert.rejects(
    expandRepos({ repositories: [{ scan: "~/gitpulse-no-such-directory" }] }),
    /Cannot scan .*gitpulse-no-such-directory/,
  );
});

test("a repository that is listed and found keeps the listed name and options", async () => {
  const root = threeRepos();
  const repos = await expandRepos({
    repositories: [{ scan: root }, { name: "frontend", path: path.join(root, "app"), allBranches: false }],
  });

  assert.deepEqual(repos, [
    { name: "api", path: path.join(root, "api") },
    { name: "web", path: path.join(root, "web") },
    { name: "frontend", path: path.join(root, "app"), allBranches: false },
  ]);
});

test("a repository is found once when two scans overlap", async () => {
  const root = threeRepos();
  const repos = await expandRepos({
    repositories: [{ scan: root }, { scan: path.join(root, "app", "..") }, { scan: root, depth: 1 }],
  });

  assert.deepEqual(
    repos.map((repo) => repo.name),
    ["api", "app", "web"],
  );
});

test("a repository that is reached through a subdirectory path is found once", async () => {
  const root = threeRepos();
  const sub = makeDir(root, "app", "src");
  const repos = await expandRepos({ repositories: [{ path: sub, name: "listed" }, { scan: root }] });

  assert.deepEqual(
    repos.map((repo) => repo.name),
    ["listed", "api", "web"],
  );
});

test("a listed path that is not a repository does not stop the scan", async () => {
  const root = threeRepos();
  const missing = path.join(root, "gone");
  const repos = await expandRepos({ repositories: [missing, { scan: root }] });

  assert.deepEqual(
    repos.map((repo) => repo.name),
    ["gone", "api", "app", "web"],
  );
});

test("two discovered repositories with one name take their path under the scan directory", async () => {
  const root = createTempDir();

  makeRepo(root, "one", "app");
  makeRepo(root, "two", "app");
  makeRepo(root, "solo");

  const repos = await expandRepos({ repositories: [{ scan: root }] });

  assert.deepEqual(
    repos.map((repo) => repo.name),
    ["app", "solo", "two/app"],
  );
});

test("a discovered name that a listed repository uses takes the scan directory name in front", async () => {
  const parent = createTempDir();
  const listed = makeRepo(createTempDir(), "app");
  const scanDir = makeDir(parent, "work");

  makeRepo(scanDir, "app");

  const repos = await expandRepos({ repositories: [listed, { scan: scanDir }] });

  assert.deepEqual(
    repos.map((repo) => repo.name),
    ["app", "work/app"],
  );
});

test("a name that nothing can make unique fails and asks for a name", async () => {
  const listed = makeRepo(createTempDir(), "app");
  const solo = makeRepo(createTempDir(), "app");

  await assert.rejects(
    expandRepos({ repositories: [listed, { scan: solo }] }),
    /Two repositories are named "app"\. Set a "name"/,
  );
});

test("filterRepos selects discovered repositories by name", async () => {
  const root = threeRepos();
  const repos = await filterRepos({ repositories: [{ scan: root }] }, new Set(["web", "api"]));

  assert.deepEqual(
    repos.map((repo) => repo.name),
    ["api", "web"],
  );
});

test("filterRepos explains when a scan finds nothing", async () => {
  const root = createTempDir();

  writeFileSync(path.join(root, "file.txt"), "text");

  await assert.rejects(filterRepos({ repositories: [{ scan: root }] }), /No repositories found\. The scan entries/);
});
