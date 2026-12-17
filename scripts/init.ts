import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { runCli } from "./cli-common.ts";
import { validateConfig } from "./config.ts";
import { git } from "./git.ts";
import { DEFAULT_SCAN_DEPTH, expandRepos, resolveConfigPath } from "./repo-discovery.ts";
import { expandPath } from "./utils.ts";
import type { Config, Repo, ScanInput } from "./types.ts";

export type Prompter = {
  ask: (question: string) => Promise<string>;
  close: () => void;
};

function showHelp() {
  console.log(`
Usage:
  npm run init -- [options]

Asks for the directories that hold your Git repositories, lists the repositories
it finds, and writes a config file that scans those directories. The config uses
your git config user.name and user.email as defaultAuthor.

Options:
  -c, --config <path>          Where to write the config. Defaults to $GIT_PULSE_CONFIG,
                               then ./git-pulse.config.json
      --force                  Replace an existing config file
  -h, --help                   Show help

Examples:
  npm run init
  npm run init -- --config ~/.config/git-pulse.json
  npm run init -- --force
`);
}

// Reads one line per question. The lines come from an iterator that starts
// buffering at once, so answers that arrive together on a pipe are not lost
// between two questions.
export function createPrompter(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Prompter {
  const readline = createInterface({ input, output });
  const lines = readline[Symbol.asyncIterator]();

  return {
    ask: async (question) => {
      output.write(question);

      const next = await lines.next();

      if (next.done) {
        throw new Error("The input ended before all questions were answered.");
      }

      return next.value.trim();
    },
    close: () => {
      readline.close();
    },
  };
}

// The author in the form "Name <email>", from git config. Returns undefined
// when neither value is set.
export async function readGitIdentity(cwd: string): Promise<string | undefined> {
  const name = (await git(cwd, ["config", "user.name"], { allowFailure: true })).trim();
  const email = (await git(cwd, ["config", "user.email"], { allowFailure: true })).trim();

  if (name && email) return `${name} <${email}>`;
  return name || email || undefined;
}

function isDirectory(directory: string): boolean {
  return existsSync(directory) && statSync(directory).isDirectory();
}

function listRepos(repos: Repo[], log: (message: string) => void): void {
  for (const repo of repos) {
    log(`  ${repo.name}  ${repo.path}`);
  }
}

// Asks for scan directories until at least one holds a repository. A directory
// that does not exist, or that holds no repository, is reported and skipped.
async function askScanEntries(prompter: Pick<Prompter, "ask">, log: (message: string) => void): Promise<ScanInput[]> {
  for (;;) {
    const answer = await prompter.ask(
      "Directories to scan for Git repositories, separated by commas (for example ~/code): ",
    );

    const directories = answer
      .split(",")
      .map((directory) => directory.trim())
      .filter(Boolean);

    if (!directories.length) {
      log("Enter at least one directory.");
      continue;
    }

    const missing = directories.filter((directory) => !isDirectory(expandPath(directory)));

    if (missing.length) {
      log(`Not a directory: ${missing.join(", ")}`);
      continue;
    }

    const entries: ScanInput[] = directories.map((scan) => ({ scan, depth: DEFAULT_SCAN_DEPTH }));
    const repos = await expandRepos({ repositories: entries });

    if (!repos.length) {
      log(`No Git repositories found under ${directories.join(", ")}, up to ${DEFAULT_SCAN_DEPTH} levels down.`);
      continue;
    }

    log(`Found ${repos.length} ${repos.length === 1 ? "repository" : "repositories"}:`);
    listRepos(repos, log);

    return entries;
  }
}

// Writes the config for the directories that the user names. Fails before it
// asks anything when the file exists and force is not set.
export async function initConfig(options: {
  configPath: string;
  cwd: string;
  force: boolean;
  log: (message: string) => void;
  prompter: Pick<Prompter, "ask">;
}): Promise<Config> {
  const { configPath, cwd, force, log, prompter } = options;

  if (existsSync(configPath) && !force) {
    throw new Error(`Config file already exists: ${configPath}\nUse --force to replace it.`);
  }

  const repositories = await askScanEntries(prompter, log);
  const identity = await readGitIdentity(cwd);

  const config: Config = {
    repositories,
    ...(identity !== undefined ? { defaultAuthor: [identity] } : {}),
  };

  if (identity === undefined) {
    log("git config has no user.name or user.email, so the config has no defaultAuthor.");
  } else {
    log(`defaultAuthor: ${identity}`);
  }

  const answer = await prompter.ask(`Write ${configPath}? [Y/n] `);

  if (/^n/i.test(answer)) {
    throw new Error("Nothing written.");
  }

  // The file must pass the same check that every report runs.
  validateConfig(config, configPath);

  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

  log(`Wrote ${configPath}`);
  log("Try it with: npm run weekly -- --period last-week");

  return config;
}

async function main() {
  const { values } = parseArgs({
    options: {
      config: {
        type: "string",
        short: "c",
      },
      force: {
        type: "boolean",
      },
      help: {
        type: "boolean",
        short: "h",
      },
    },
  });

  if (values.help) {
    showHelp();
    return;
  }

  const prompter = createPrompter(process.stdin, process.stdout);

  try {
    await initConfig({
      configPath: resolveConfigPath(values.config),
      cwd: process.cwd(),
      force: values.force ?? false,
      log: (message) => {
        console.log(message);
      },
      prompter,
    });
  } finally {
    prompter.close();
  }
}

if (import.meta.main) {
  runCli(main);
}
