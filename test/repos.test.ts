import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import {
  expandPath,
  filterRepos,
  loadConfig,
  normalizeRepo,
  resolveConfigPath,
  resolveRequestedRepoSet,
} from "../scripts/git-activity";
import { Config } from "../scripts/types";
import { createTempDir } from "./helpers/git-repo";

test("expandPath replaces a lone ~ with the home directory", () => {
  assert.equal(expandPath("~"), path.resolve(os.homedir()));
});

test("expandPath replaces a leading ~/ with the home directory", () => {
  assert.equal(
    expandPath("~/code/app"),
    path.join(os.homedir(), "code", "app"),
  );
});

test("expandPath resolves a relative path against the working directory", () => {
  assert.equal(expandPath("code/app"), path.resolve("code/app"));
  assert.equal(expandPath("./app"), path.resolve("app"));
  assert.equal(expandPath("../app"), path.resolve("..", "app"));
});

test("expandPath keeps an absolute path", () => {
  assert.equal(expandPath("/srv/app"), "/srv/app");
  assert.equal(expandPath("/srv/app/../api"), "/srv/api");
});

test("expandPath leaves ~user and a ~ inside a path alone", () => {
  assert.equal(expandPath("~user/app"), path.resolve("~user/app"));
  assert.equal(expandPath("/srv/~/app"), "/srv/~/app");
});

test("normalizeRepo names a string entry after its directory", () => {
  assert.deepEqual(normalizeRepo("/srv/my-app"), {
    name: "my-app",
    path: "/srv/my-app",
  });

  assert.deepEqual(normalizeRepo("~/code/my-app"), {
    name: "my-app",
    path: path.join(os.homedir(), "code", "my-app"),
  });
});

test("normalizeRepo keeps the name of an object entry", () => {
  assert.deepEqual(normalizeRepo({ name: "shared", path: "/srv/components" }), {
    name: "shared",
    path: "/srv/components",
  });
});

test("normalizeRepo names an object entry without a name after its directory", () => {
  assert.equal(normalizeRepo({ path: "/srv/api" }).name, "api");
  assert.equal(normalizeRepo({ name: "", path: "/srv/api" }).name, "api");
});

test("normalizeRepo copies only the options that are set", () => {
  assert.deepEqual(normalizeRepo({ path: "/srv/api" }), {
    name: "api",
    path: "/srv/api",
  });

  assert.deepEqual(
    normalizeRepo({
      allBranches: false,
      author: ["Ann", "Bob"],
      includeMergeCommits: false,
      path: "/srv/api",
    }),
    {
      allBranches: false,
      author: ["Ann", "Bob"],
      includeMergeCommits: false,
      name: "api",
      path: "/srv/api",
    },
  );
});

test("resolveRequestedRepoSet is undefined without names", () => {
  assert.equal(resolveRequestedRepoSet(undefined), undefined);
  assert.equal(resolveRequestedRepoSet(""), undefined);
  assert.equal(resolveRequestedRepoSet(" , ,"), undefined);
});

test("resolveRequestedRepoSet splits on commas and trims names", () => {
  assert.deepEqual(
    resolveRequestedRepoSet("app, api ,,web"),
    new Set(["app", "api", "web"]),
  );
});

const CONFIG: Config = {
  repositories: [
    "/srv/app",
    { name: "backend", path: "/srv/api" },
    { path: "/srv/web" },
  ],
};

test("filterRepos returns every repository without a filter", () => {
  assert.deepEqual(
    filterRepos(CONFIG).map((repo) => repo.name),
    ["app", "backend", "web"],
  );
});

test("filterRepos keeps config order and matches the normalized name", () => {
  assert.deepEqual(
    filterRepos(CONFIG, new Set(["web", "backend"])).map((repo) => repo.name),
    ["backend", "web"],
  );
});

test("filterRepos does not match the directory of a renamed repository", () => {
  assert.throws(
    () => filterRepos(CONFIG, new Set(["api"])),
    /No configured repositories matched: api/,
  );
});

test("filterRepos lists every requested name when none matches", () => {
  assert.throws(
    () => filterRepos(CONFIG, new Set(["x", "y"])),
    /No configured repositories matched: x, y/,
  );
});

test("filterRepos rejects an empty repository list", () => {
  assert.throws(
    () => filterRepos({ repositories: [] }),
    /No repositories configured\./,
  );
});

test("loadConfig reads a config file", () => {
  const configPath = path.join(createTempDir(), "config.json");
  const config = { defaultDays: 3, repositories: ["/srv/app"] };

  writeFileSync(configPath, JSON.stringify(config));
  assert.deepEqual(loadConfig(configPath), config);
});

test("loadConfig fails for a missing file and names the path", () => {
  const configPath = path.join(createTempDir(), "missing.json");

  assert.throws(() => loadConfig(configPath), {
    message: `Config file not found: ${configPath}`,
  });
});

test("loadConfig fails without a repositories array", () => {
  const dir = createTempDir();
  const configPath = path.join(dir, "config.json");

  for (const content of [`{}`, `{"repositories": "app"}`]) {
    writeFileSync(configPath, content);

    assert.throws(
      () => loadConfig(configPath),
      /must contain a "repositories" array/,
    );
  }
});

test("loadConfig fails for invalid JSON", () => {
  const configPath = path.join(createTempDir(), "config.json");

  writeFileSync(configPath, "{ not json");
  assert.throws(() => loadConfig(configPath), SyntaxError);
});

const originalEnvConfig = process.env.WEEKLY_GIT_CONFIG;

afterEach(() => {
  if (originalEnvConfig === undefined) {
    delete process.env.WEEKLY_GIT_CONFIG;
  } else {
    process.env.WEEKLY_GIT_CONFIG = originalEnvConfig;
  }
});

test("resolveConfigPath prefers the argument, then the environment", () => {
  process.env.WEEKLY_GIT_CONFIG = "/etc/from-env.json";

  assert.equal(resolveConfigPath("/etc/from-arg.json"), "/etc/from-arg.json");
  assert.equal(resolveConfigPath(), "/etc/from-env.json");
});

test("resolveConfigPath falls back to the file in the working directory", () => {
  delete process.env.WEEKLY_GIT_CONFIG;

  assert.equal(
    resolveConfigPath(),
    path.resolve("weekly-git-agent-setup.json"),
  );
});

test("resolveConfigPath expands ~ in the argument", () => {
  assert.equal(
    resolveConfigPath("~/gitpulse.json"),
    path.join(os.homedir(), "gitpulse.json"),
  );
});
