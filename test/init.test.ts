import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

import { initConfig, readGitIdentity } from "../scripts/init.ts";
import type { Payload } from "../scripts/types.ts";
import { createTempDir, runGit } from "./helpers/git-repo.ts";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");

function makeRepo(parent: string, name: string): string {
  const dir = path.join(parent, name);

  mkdirSync(dir, { recursive: true });
  runGit(dir, ["init", "--quiet", "--initial-branch=main"]);

  return dir;
}

// A directory with two repositories and one plain directory.
function codeDir(): string {
  const root = createTempDir();

  makeRepo(root, "app");
  makeRepo(root, "api");
  mkdirSync(path.join(root, "notes"));

  return root;
}

// A global Git config that holds an identity. The tests run with an empty one.
function identityConfig(lines: string[]): string {
  const file = path.join(createTempDir(), "gitconfig");

  writeFileSync(file, `[user]\n${lines.join("\n")}\n`);
  return file;
}

function scripted(answers: string[]): { asked: string[]; ask: (question: string) => Promise<string> } {
  const asked: string[] = [];

  return {
    asked,
    ask: (question) => {
      asked.push(question);

      const answer = answers.shift();

      return answer === undefined ? Promise.reject(new Error("no answer left")) : Promise.resolve(answer);
    },
  };
}

function runInit(args: string[], input: string, extraEnv: NodeJS.ProcessEnv = {}) {
  const { GIT_PULSE_CONFIG: _ignored, WEEKLY_GIT_CONFIG: _ignoredLegacy, ...env } = process.env;

  const result = spawnSync(process.execPath, [path.join(PROJECT_ROOT, "scripts", "init.ts"), ...args], {
    cwd: createTempDir(),
    encoding: "utf8",
    env: { ...env, ...extraEnv },
    input,
  });

  return { status: result.status, stderr: result.stderr, stdout: result.stdout };
}

describe("readGitIdentity", () => {
  test("joins the name and the email", async () => {
    const original = process.env.GIT_CONFIG_GLOBAL;

    process.env.GIT_CONFIG_GLOBAL = identityConfig(["\tname = Ann Lee", "\temail = ann@example.com"]);

    try {
      assert.equal(await readGitIdentity(createTempDir()), "Ann Lee <ann@example.com>");
    } finally {
      process.env.GIT_CONFIG_GLOBAL = original;
    }
  });

  test("uses the one that is set", async () => {
    const original = process.env.GIT_CONFIG_GLOBAL;

    try {
      process.env.GIT_CONFIG_GLOBAL = identityConfig(["\tname = Ann Lee"]);
      assert.equal(await readGitIdentity(createTempDir()), "Ann Lee");

      process.env.GIT_CONFIG_GLOBAL = identityConfig(["\temail = ann@example.com"]);
      assert.equal(await readGitIdentity(createTempDir()), "ann@example.com");
    } finally {
      process.env.GIT_CONFIG_GLOBAL = original;
    }
  });

  test("is undefined when neither is set", async () => {
    assert.equal(await readGitIdentity(createTempDir()), undefined);
  });
});

describe("initConfig", () => {
  test("writes a scan entry for each directory and no defaultAuthor without an identity", async () => {
    const dir = codeDir();
    const configPath = path.join(createTempDir(), "nested", "config.json");
    const prompter = scripted([dir, ""]);
    const log: string[] = [];

    const config = await initConfig({
      configPath,
      cwd: createTempDir(),
      force: false,
      log: (message) => log.push(message),
      prompter,
    });

    assert.deepEqual(config, { repositories: [{ scan: dir, depth: 2 }] });
    assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), config);
    assert.ok(readFileSync(configPath, "utf8").endsWith("}\n"));
    assert.ok(log.includes("Found 2 repositories:"));
    assert.ok(log.includes(`  api  ${path.join(dir, "api")}`));
    assert.ok(log.includes(`  app  ${path.join(dir, "app")}`));
    assert.ok(log.some((line) => line.includes("no defaultAuthor")));
    assert.ok(!log.some((line) => line.includes("notes")));
  });

  test("accepts several directories and writes the Git identity as an author list", async () => {
    const first = codeDir();
    const second = createTempDir();
    const original = process.env.GIT_CONFIG_GLOBAL;

    makeRepo(second, "tools");
    process.env.GIT_CONFIG_GLOBAL = identityConfig(["\tname = Ann (Work)", "\temail = ann+git@example.com"]);

    const configPath = path.join(createTempDir(), "config.json");

    try {
      const config = await initConfig({
        configPath,
        cwd: createTempDir(),
        force: false,
        log: () => {},
        prompter: scripted([`${first}, ${second}`, "y"]),
      });

      assert.deepEqual(config, {
        defaultAuthor: ["Ann (Work) <ann+git@example.com>"],
        repositories: [
          { scan: first, depth: 2 },
          { scan: second, depth: 2 },
        ],
      });
    } finally {
      process.env.GIT_CONFIG_GLOBAL = original;
    }
  });

  test("asks again for a directory that is missing or holds no repository", async () => {
    const missing = path.join(createTempDir(), "missing");
    const empty = createTempDir();
    const dir = codeDir();
    const prompter = scripted(["", missing, empty, dir, ""]);
    const log: string[] = [];

    await initConfig({
      configPath: path.join(createTempDir(), "config.json"),
      cwd: createTempDir(),
      force: false,
      log: (message) => log.push(message),
      prompter,
    });

    assert.equal(prompter.asked.filter((question) => question.startsWith("Directories")).length, 4);
    assert.ok(log.includes("Enter at least one directory."));
    assert.ok(log.includes(`Not a directory: ${missing}`));
    assert.ok(log.some((line) => line.startsWith(`No Git repositories found under ${empty}`)));
  });

  test("writes nothing when the answer to the last question is no", async () => {
    const configPath = path.join(createTempDir(), "config.json");

    await assert.rejects(
      initConfig({
        configPath,
        cwd: createTempDir(),
        force: false,
        log: () => {},
        prompter: scripted([codeDir(), "n"]),
      }),
      /Nothing written\./,
    );

    assert.equal(existsSync(configPath), false);
  });

  test("refuses to replace a file before it asks anything, unless force is set", async () => {
    const configPath = path.join(createTempDir(), "config.json");
    const prompter = scripted([codeDir(), ""]);

    writeFileSync(configPath, "keep");

    await assert.rejects(
      initConfig({ configPath, cwd: createTempDir(), force: false, log: () => {}, prompter }),
      new RegExp(`Config file already exists: ${configPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\nUse --force`),
    );

    assert.deepEqual(prompter.asked, []);
    assert.equal(readFileSync(configPath, "utf8"), "keep");

    await initConfig({ configPath, cwd: createTempDir(), force: true, log: () => {}, prompter });

    assert.notEqual(readFileSync(configPath, "utf8"), "keep");
  });
});

describe("npm run init", () => {
  test("reads the answers from a pipe and writes a config that the weekly report accepts", () => {
    const dir = codeDir();
    const configPath = path.join(createTempDir(), "config.json");
    const gitConfig = identityConfig(["\tname = Ann", "\temail = ann@example.com"]);

    const result = runInit(["--config", configPath], `${dir}\n\n`, { GIT_CONFIG_GLOBAL: gitConfig });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Found 2 repositories:/);
    assert.match(result.stdout, new RegExp(`Wrote ${configPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

    assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), {
      defaultAuthor: ["Ann <ann@example.com>"],
      repositories: [{ scan: dir, depth: 2 }],
    });

    const report = spawnSync(
      process.execPath,
      [path.join(PROJECT_ROOT, "scripts", "weekly-git-activity.ts"), "--config", configPath, "--json", "--days", "1"],
      { cwd: PROJECT_ROOT, encoding: "utf8" },
    );

    assert.equal(report.status, 0, report.stderr);

    const payload = JSON.parse(report.stdout) as Payload;

    assert.deepEqual(
      payload.repositories.map((repo) => repo.name),
      ["api", "app"],
    );
  });

  test("fails without a config when the input ends early", () => {
    const configPath = path.join(createTempDir(), "config.json");
    const result = runInit(["--config", configPath], "");

    assert.equal(result.status, 1);
    assert.match(result.stderr, /The input ended before all questions were answered\./);
    assert.equal(existsSync(configPath), false);
  });

  test("fails on an existing file without --force", () => {
    const configPath = path.join(createTempDir(), "config.json");

    writeFileSync(configPath, "keep");

    const result = runInit(["--config", configPath], `${codeDir()}\n\n`);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Config file already exists/);
    assert.match(result.stderr, /Use --force to replace it\./);
    assert.equal(readFileSync(configPath, "utf8"), "keep");
  });

  test("replaces an existing file with --force", () => {
    const configPath = path.join(createTempDir(), "config.json");

    writeFileSync(configPath, "keep");

    const result = runInit(["--config", configPath, "--force"], `${codeDir()}\n\n`);

    assert.equal(result.status, 0, result.stderr);
    assert.notEqual(readFileSync(configPath, "utf8"), "keep");
  });

  test("writes to GIT_PULSE_CONFIG when --config is not given", () => {
    const configPath = path.join(createTempDir(), "from-env.json");
    const result = runInit([], `${codeDir()}\n\n`, { GIT_PULSE_CONFIG: configPath });

    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(configPath));
  });

  test("prints help", () => {
    const result = runInit(["--help"], "");

    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage:\n {2}npm run init/);
    assert.match(result.stdout, /--force/);
  });
});
