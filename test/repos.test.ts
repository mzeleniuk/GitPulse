import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";

import {
  CONFIG_FILE_NAME,
  filterRepos,
  normalizeRepo,
  resolveConfigPath,
  resolveRequestedRepoSet,
} from "../scripts/repo-discovery.ts";
import { expandPath } from "../scripts/utils.ts";
import type { Config } from "../scripts/types.ts";
import { createTempDir } from "./helpers/git-repo.ts";

test("expandPath replaces a lone ~ with the home directory", () => {
  assert.equal(expandPath("~"), path.resolve(os.homedir()));
});

test("expandPath replaces a leading ~/ with the home directory", () => {
  assert.equal(expandPath("~/code/app"), path.join(os.homedir(), "code", "app"));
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

test("normalizeRepo keeps a webUrlTemplate", () => {
  const webUrlTemplate = "https://git.example.com/{path}/commit/{hash}";

  assert.deepEqual(normalizeRepo({ path: "/srv/api", webUrlTemplate }), {
    name: "api",
    path: "/srv/api",
    webUrlTemplate,
  });
});

test("resolveRequestedRepoSet is undefined without names", () => {
  assert.equal(resolveRequestedRepoSet(undefined), undefined);
  assert.equal(resolveRequestedRepoSet(""), undefined);
  assert.equal(resolveRequestedRepoSet(" , ,"), undefined);
});

test("resolveRequestedRepoSet splits on commas and trims names", () => {
  assert.deepEqual(resolveRequestedRepoSet("app, api ,,web"), new Set(["app", "api", "web"]));
});

const CONFIG: Config = {
  repositories: ["/srv/app", { name: "backend", path: "/srv/api" }, { path: "/srv/web" }],
};

test("filterRepos returns every repository without a filter", async () => {
  assert.deepEqual(
    (await filterRepos(CONFIG)).map((repo) => repo.name),
    ["app", "backend", "web"],
  );
});

test("filterRepos keeps config order and matches the normalized name", async () => {
  assert.deepEqual(
    (await filterRepos(CONFIG, new Set(["web", "backend"]))).map((repo) => repo.name),
    ["backend", "web"],
  );
});

test("filterRepos does not match the directory of a renamed repository", async () => {
  await assert.rejects(filterRepos(CONFIG, new Set(["api"])), /No configured repositories matched: api/);
});

test("filterRepos lists every requested name when none matches", async () => {
  await assert.rejects(filterRepos(CONFIG, new Set(["x", "y"])), /No configured repositories matched: x, y/);
});

test("filterRepos rejects an empty repository list", async () => {
  await assert.rejects(filterRepos({ repositories: [] }), /No repositories configured\./);
});

const originalEnv = {
  GIT_PULSE_CONFIG: process.env.GIT_PULSE_CONFIG,
  WEEKLY_GIT_CONFIG: process.env.WEEKLY_GIT_CONFIG,
};

const originalCwd = process.cwd();

// Runs resolveConfigPath with the given environment in an empty working
// directory that holds the named files. Returns the path and the stderr lines.
function resolveInTempDir(
  files: string[],
  env: { GIT_PULSE_CONFIG?: string; WEEKLY_GIT_CONFIG?: string } = {},
  configArg?: string,
) {
  const cwd = createTempDir();

  for (const file of files) {
    writeFileSync(path.join(cwd, file), "{}");
  }

  for (const [key, value] of Object.entries(env)) {
    process.env[key] = value;
  }

  process.chdir(cwd);

  const error = mock.method(console, "error", () => {});

  try {
    const resolved = resolveConfigPath(configArg);

    return {
      cwd,
      notices: error.mock.calls.map((call) => call.arguments.join(" ")),
      path: resolved,
    };
  } finally {
    error.mock.restore();
  }
}

afterEach(() => {
  process.chdir(originalCwd);

  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

beforeEach(() => {
  delete process.env.GIT_PULSE_CONFIG;
  delete process.env.WEEKLY_GIT_CONFIG;
});

test("resolveConfigPath prefers the argument over both environment variables", () => {
  const result = resolveInTempDir(
    [CONFIG_FILE_NAME],
    { GIT_PULSE_CONFIG: "/etc/new.json", WEEKLY_GIT_CONFIG: "/etc/old.json" },
    "/etc/from-arg.json",
  );

  assert.equal(result.path, "/etc/from-arg.json");
  assert.deepEqual(result.notices, []);
});

test("resolveConfigPath prefers GIT_PULSE_CONFIG over WEEKLY_GIT_CONFIG and prints no notice", () => {
  const result = resolveInTempDir([], { GIT_PULSE_CONFIG: "/etc/new.json", WEEKLY_GIT_CONFIG: "/etc/old.json" });

  assert.equal(result.path, "/etc/new.json");
  assert.deepEqual(result.notices, []);
});

test("resolveConfigPath uses WEEKLY_GIT_CONFIG and prints a deprecation notice", () => {
  const result = resolveInTempDir([CONFIG_FILE_NAME], { WEEKLY_GIT_CONFIG: "/etc/old.json" });

  assert.equal(result.path, "/etc/old.json");
  assert.deepEqual(result.notices, [
    "Deprecated: the WEEKLY_GIT_CONFIG environment variable is renamed to GIT_PULSE_CONFIG.",
  ]);
});

test("resolveConfigPath prefers the environment over the file in the working directory", () => {
  const result = resolveInTempDir([CONFIG_FILE_NAME], { GIT_PULSE_CONFIG: "/etc/new.json" });
  assert.equal(result.path, "/etc/new.json");
});

test("resolveConfigPath falls back to the file in the working directory", () => {
  const result = resolveInTempDir([]);

  assert.equal(result.path, path.join(result.cwd, CONFIG_FILE_NAME));
  assert.deepEqual(result.notices, []);
});

test("resolveConfigPath expands ~ in the argument", () => {
  assert.equal(resolveConfigPath("~/gitpulse.json"), path.join(os.homedir(), "gitpulse.json"));
});
