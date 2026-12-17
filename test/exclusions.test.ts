import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";

import { validateConfig } from "../scripts/config.ts";
import {
  excludeCommits,
  excludedMessage,
  resolveExclusions,
  stripTrailers,
  withoutTrailers,
} from "../scripts/filters.ts";
import { normalizeRepo } from "../scripts/repo-discovery.ts";
import type { AttributionPayload, Payload } from "../scripts/types.ts";
import { makeCommit } from "./helpers/fixtures.ts";
import { commit, createTempDir, type Identity, initRepo } from "./helpers/git-repo.ts";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const CONFIG_PATH = "/srv/git-pulse.config.json";

const ANN: Identity = { email: "ann@example.com", name: "Ann" };
const BOT: Identity = { email: "49699333+dependabot[bot]@users.noreply.github.com", name: "dependabot[bot]" };

const RANGE = ["--since", "2026-05-01", "--until", "2026-05-31"];

function runCli(script: string, args: string[]) {
  const { GIT_PULSE_CONFIG: _ignored, WEEKLY_GIT_CONFIG: _ignoredLegacy, ...env } = process.env;

  const result = spawnSync(process.execPath, [path.join(PROJECT_ROOT, "scripts", script), ...args], {
    cwd: PROJECT_ROOT,
    encoding: "utf8",
    env,
  });

  return { status: result.status, stderr: result.stderr, stdout: result.stdout };
}

function writeConfig(config: unknown): string {
  const configPath = path.join(createTempDir(), "config.json");

  writeFileSync(configPath, JSON.stringify(config));
  return configPath;
}

function failure(raw: unknown): string {
  try {
    validateConfig(raw, CONFIG_PATH);
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.message;
  }

  return assert.fail("validateConfig did not throw");
}

describe("excludeCommits", () => {
  const human = makeCommit({ authorEmail: "ann@example.com", authorName: "Ann", subject: "Add parser" });

  const bot = makeCommit({
    authorEmail: "49699333+dependabot[bot]@users.noreply.github.com",
    authorName: "dependabot[bot]",
    hash: "bbbbbbbb",
    subject: "Bump lodash from 4.17.20 to 4.17.21",
  });

  const release = makeCommit({ hash: "cccccccc", subject: "v1.2.3" });

  test("returns the same commits when nothing is configured", () => {
    const commits = [human, bot];
    assert.deepEqual(excludeCommits(commits, { authors: [], subjects: [] }), { commits, excludedCount: 0 });
  });

  test("drops a commit whose author name matches", () => {
    const result = excludeCommits([human, bot], { authors: ["\\[bot\\]"], subjects: [] });
    assert.deepEqual(result, { commits: [human], excludedCount: 1 });
  });

  test("matches the author email too", () => {
    const result = excludeCommits([human, bot], { authors: ["<ann@example\\.com>"], subjects: [] });
    assert.deepEqual(result, { commits: [bot], excludedCount: 1 });
  });

  test("matches case insensitively", () => {
    const result = excludeCommits([human, bot], { authors: ["DEPENDABOT"], subjects: ["^BUMP "] });
    assert.deepEqual(result, { commits: [human], excludedCount: 1 });
  });

  test("drops a commit whose subject matches", () => {
    const result = excludeCommits([human, bot, release], {
      authors: [],
      subjects: ["^v\\d+\\.\\d+\\.\\d+$", "^Bump "],
    });

    assert.deepEqual(result, { commits: [human], excludedCount: 2 });
  });

  test("counts a commit once when an author and a subject pattern both match", () => {
    const result = excludeCommits([human, bot], { authors: ["bot"], subjects: ["^Bump"] });
    assert.equal(result.excludedCount, 1);
  });

  test("treats a regular expression metacharacter as a pattern, not a literal", () => {
    const result = excludeCommits([human, bot], { authors: [], subjects: ["^Add .+$"] });
    assert.deepEqual(result.commits, [bot]);
  });
});

describe("resolveExclusions", () => {
  const config = { excludeAuthors: ["bot"], excludeSubjects: ["^Bump"], repositories: [] };

  test("uses the global lists without a repository", () => {
    assert.deepEqual(resolveExclusions({ config }), { authors: ["bot"], subjects: ["^Bump"] });
  });

  test("defaults to empty lists", () => {
    assert.deepEqual(resolveExclusions({ config: { repositories: [] } }), { authors: [], subjects: [] });
  });

  test("a repository list replaces the global list", () => {
    const repo = normalizeRepo({ excludeAuthors: ["ci"], path: "/srv/app" });
    assert.deepEqual(resolveExclusions({ config, repo }), { authors: ["ci"], subjects: ["^Bump"] });
  });

  test("an empty repository list turns the global exclusions off", () => {
    const repo = normalizeRepo({ excludeAuthors: [], excludeSubjects: [], path: "/srv/app" });
    assert.deepEqual(resolveExclusions({ config, repo }), { authors: [], subjects: [] });
  });
});

describe("stripTrailers", () => {
  test("removes a trailer block after a paragraph", () => {
    const body =
      "Explain the change.\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nSigned-off-by: Ann <ann@example.com>";

    assert.equal(stripTrailers(body), "Explain the change.");
  });

  test("returns undefined when the body is only trailers", () => {
    assert.equal(stripTrailers("Co-Authored-By: Claude <noreply@anthropic.com>"), undefined);
  });

  test("keeps a body without trailers", () => {
    const body = "First paragraph.\n\nSecond paragraph.";
    assert.equal(stripTrailers(body), body);
  });

  test("keeps a last paragraph that mixes prose and trailers", () => {
    const body = "Explain.\n\nSee the ticket for details.\nSigned-off-by: Ann <ann@example.com>";
    assert.equal(stripTrailers(body), body);
  });

  test("keeps a trailer line in the middle of the body", () => {
    const body = "Co-Authored-By: Claude <noreply@anthropic.com>\n\nMore text after it.";
    assert.equal(stripTrailers(body), body);
  });

  test("removes a trailer with a continuation line", () => {
    const body = "Explain.\n\nCloses: #12\n  and #13\nSigned-off-by: Ann <ann@example.com>";
    assert.equal(stripTrailers(body), "Explain.");
  });

  test("keeps earlier paragraphs separated", () => {
    const body = "One.\n\nTwo.\n\nSigned-off-by: Ann <ann@example.com>";
    assert.equal(stripTrailers(body), "One.\n\nTwo.");
  });
});

describe("withoutTrailers", () => {
  test("leaves a commit without a body alone", () => {
    const entry = makeCommit();
    assert.equal(withoutTrailers(entry), entry);
  });

  test("drops the body when only trailers are left", () => {
    const entry = makeCommit({ body: "Signed-off-by: Ann <ann@example.com>" });
    assert.equal("body" in withoutTrailers(entry), false);
  });

  test("keeps the other fields", () => {
    const entry = makeCommit({ body: "Text.\n\nSigned-off-by: Ann <ann@example.com>", url: "https://example.com/c/1" });
    assert.deepEqual(withoutTrailers(entry), { ...entry, body: "Text." });
  });
});

describe("excludedMessage", () => {
  test("uses the singular for one commit", () => {
    assert.equal(excludedMessage(1), "1 commit excluded");
    assert.equal(excludedMessage(3), "3 commits excluded");
  });
});

describe("config validation", () => {
  test("accepts the keys at the top level and per repository", () => {
    const raw = {
      excludeAuthors: ["\\[bot\\]"],
      excludeSubjects: ["^Bump ", "^v\\d+"],
      repositories: [{ excludeAuthors: [], excludeSubjects: ["^WIP"], path: "/srv/app" }],
    };

    assert.deepEqual(validateConfig(raw, CONFIG_PATH), { config: raw, warnings: [] });
  });

  test("names a key that is not an array", () => {
    const message = failure({
      excludeAuthors: "bot",
      repositories: [{ excludeSubjects: 3, path: "/srv/app" }],
    });

    assert.ok(message.includes('\n  - excludeAuthors must be an array of regular expressions, got "bot"'));
    assert.ok(message.includes("\n  - repositories[0].excludeSubjects must be an array of regular expressions, got 3"));
  });

  test("names an entry that is empty or not a string", () => {
    const message = failure({ excludeAuthors: ["bot", "", 4], repositories: ["/srv/app"] });

    assert.ok(message.includes('\n  - excludeAuthors[1] must be a non-empty regular expression, got ""'));
    assert.ok(message.includes("\n  - excludeAuthors[2] must be a non-empty regular expression, got 4"));
  });

  test("names a pattern that does not compile", () => {
    const message = failure({
      excludeSubjects: ["(unclosed"],
      repositories: [{ excludeAuthors: ["[bad"], path: "/srv/app" }],
    });

    assert.match(message, /\n {2}- excludeSubjects\[0\] is not a valid pattern: /);
    assert.match(message, /\n {2}- repositories\[0\]\.excludeAuthors\[0\] is not a valid pattern: /);
  });
});

describe("CLI against a repository with bot commits", () => {
  let app: string;
  let other: string;
  let config: string;

  before(() => {
    app = initRepo();

    commit(app, "Add parser\n\nBody line\n\nCo-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>", {
      date: "2026-05-10T10:00:00+00:00",
      identity: ANN,
    });

    commit(app, "Bump lodash from 4.17.20 to 4.17.21", {
      date: "2026-05-11T10:00:00+00:00",
      identity: BOT,
    });

    commit(app, "v1.2.3", { date: "2026-05-12T10:00:00+00:00", identity: ANN });

    other = initRepo();

    commit(other, "Bump axios", { date: "2026-05-13T10:00:00+00:00", identity: BOT });

    config = writeConfig({
      excludeAuthors: ["\\[bot\\]"],
      repositories: [
        { name: "app", path: app },
        { excludeAuthors: [], name: "other", path: other },
      ],
    });
  });

  test("the weekly JSON reports the excluded count and leaves the commit out", () => {
    const result = runCli("weekly-git-activity.ts", ["--config", config, ...RANGE, "--json"]);

    assert.equal(result.status, 0, result.stderr);

    const payload = JSON.parse(result.stdout) as Payload;
    const [first, second] = payload.repositories;

    assert.ok(first && !("error" in first));
    assert.ok(second && !("error" in second));
    assert.equal(first.excludedCount, 1);
    assert.deepEqual(
      first.commits.map((entry) => entry.subject),
      ["Add parser", "v1.2.3"],
    );
    assert.equal(second.excludedCount, undefined);
    assert.equal(second.commitCount, 1);
    assert.equal(payload.totals.commits, 3);
  });

  test("the weekly Markdown says how many commits were excluded", () => {
    const result = runCli("weekly-git-activity.ts", ["--config", config, ...RANGE]);

    assert.equal(result.status, 0, result.stderr);

    const [, appSection = "", otherSection = ""] = result.stdout.split(/^## /m);

    assert.ok(appSection.startsWith("app\n\n_1 commit excluded._\n"));
    assert.equal(appSection.includes("Bump lodash"), false);
    assert.equal(otherSection.includes("excluded"), false);
    assert.ok(otherSection.includes("Bump axios"));
  });

  test("excludeSubjects drops version tags", () => {
    const subjectConfig = writeConfig({
      excludeSubjects: ["^v\\d+\\.\\d+\\.\\d+$", "^Bump "],
      repositories: [{ name: "app", path: app }],
    });

    const result = runCli("weekly-git-activity.ts", ["--config", subjectConfig, ...RANGE, "--json"]);
    const payload = JSON.parse(result.stdout) as Payload;
    const [repo] = payload.repositories;

    assert.ok(repo && !("error" in repo));
    assert.equal(repo.excludedCount, 2);
    assert.deepEqual(
      repo.commits.map((entry) => entry.subject),
      ["Add parser"],
    );
  });

  test("the attribution report counts without the excluded commits", () => {
    const result = runCli("claude-monthly.ts", ["--config", config, ...RANGE, "--json"]);

    assert.equal(result.status, 0, result.stderr);

    const payload = JSON.parse(result.stdout) as AttributionPayload;
    const [first] = payload.repositories;

    assert.ok(first && !("error" in first));
    assert.equal(first.excludedCount, 1);
    assert.equal(first.stats.totalCommits, 2);
    assert.equal(payload.totals.totalCommits, 3);

    const text = runCli("claude-monthly.ts", ["--config", config, ...RANGE]);

    assert.ok(text.stdout.includes("Commits: 2 total, 1 with AI attribution (50.0%)\n1 commit excluded."));
  });

  test("an invalid pattern stops the command before it reads a commit", () => {
    const badConfig = writeConfig({ excludeSubjects: ["(open"], repositories: [{ path: app }] });
    const result = runCli("weekly-git-activity.ts", ["--config", badConfig, ...RANGE]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /excludeSubjects\[0\] is not a valid pattern/);
  });
});

describe("--strip-trailers", () => {
  let configPath: string;

  before(() => {
    const repo = initRepo();

    commit(
      repo,
      "Add report\n\nExplain the change.\n\nCo-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>\nSigned-off-by: Ann <ann@example.com>",
      { date: "2026-05-10T10:00:00+00:00", identity: ANN },
    );

    configPath = writeConfig({ repositories: [{ name: "app", path: repo }] });
  });

  function weekly(...args: string[]) {
    const result = runCli("weekly-git-activity.ts", ["--config", configPath, ...RANGE, "--bodies", ...args]);

    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }

  function firstBody(json: string): string | undefined {
    const [repo] = (JSON.parse(json) as Payload).repositories;

    assert.ok(repo && !("error" in repo));
    return repo.commits[0]?.body;
  }

  test("Markdown drops the trailer block by default", () => {
    const markdown = weekly();

    assert.ok(markdown.includes("  - Explain the change."));
    assert.equal(markdown.includes("Co-Authored-By"), false);
    assert.equal(markdown.includes("Signed-off-by"), false);
  });

  test("--no-strip-trailers keeps the trailers in Markdown", () => {
    const markdown = weekly("--no-strip-trailers");

    assert.ok(markdown.includes("  - Co-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>"));
    assert.ok(markdown.includes("  - Signed-off-by: Ann <ann@example.com>"));
  });

  test("JSON keeps the full body by default", () => {
    assert.match(firstBody(weekly("--json")) ?? "", /Co-Authored-By: Claude Opus 4\.5/);
  });

  test("--strip-trailers drops the trailer block from JSON", () => {
    assert.equal(firstBody(weekly("--json", "--strip-trailers")), "Explain the change.");
  });
});
