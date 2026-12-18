import Anthropic from "@anthropic-ai/sdk";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";

import { LLM_DATA_NOTICE, LLM_INSTRUCTION } from "../scripts/prompt.ts";
import {
  DEFAULT_SUMMARY_MODEL,
  describeApiError,
  formatUsage,
  requireApiKey,
  resolveSummaryModel,
  resolveSummaryOptions,
  summarizeReport,
} from "../scripts/summarize.ts";
import type { Config } from "../scripts/types.ts";
import { type FakeClaude, type FakeOptions, type FakeRequest, startFakeClaude } from "./helpers/fake-claude.ts";
import { commit, createTempDir, type Identity, initRepo } from "./helpers/git-repo.ts";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");

const ANN: Identity = { email: "ann@example.com", name: "Ann" };
const BOB: Identity = { email: "bob@example.com", name: "Bob" };

const CONFIG: Config = { repositories: [] };
const RANGE = ["--since", "2026-05-01", "--until", "2026-05-31"];

type MessagesBody = {
  max_tokens: number;
  messages: { content: string; role: string }[];
  model: string;
  stream: boolean;
  system: string;
};

// Starts a fake Claude API and points the Anthropic client of this process at
// it. The CLI tests pass the same address to the spawned script.
async function withFakeClaude(options: FakeOptions, run: (fake: FakeClaude) => Promise<void>): Promise<void> {
  const fake = await startFakeClaude(options);
  const previous = process.env.ANTHROPIC_BASE_URL;

  process.env.ANTHROPIC_BASE_URL = fake.baseURL;

  try {
    await run(fake);
  } finally {
    if (previous === undefined) {
      delete process.env.ANTHROPIC_BASE_URL;
    } else {
      process.env.ANTHROPIC_BASE_URL = previous;
    }

    await fake.close();
  }
}

function bodyOf(request: FakeRequest | undefined): MessagesBody {
  assert.ok(request, "the fake API got no request");
  return request.body as MessagesBody;
}

// The SDK picks the header for the key, so the test accepts any header that holds it.
function carriesKey(request: FakeRequest | undefined, key: string): boolean {
  return Object.values(request?.headers ?? {}).some((value) => String(value).includes(key));
}

function userMessage(request: FakeRequest | undefined): string {
  return bodyOf(request).messages[0]?.content ?? "";
}

describe("resolveSummaryModel", () => {
  test("defaults to Claude Sonnet 5.5", () => {
    assert.equal(DEFAULT_SUMMARY_MODEL, "claude-sonnet-5-5");
    assert.equal(resolveSummaryModel(undefined, CONFIG), "claude-sonnet-5-5");
  });

  test("lets the config key replace the default", () => {
    assert.equal(resolveSummaryModel(undefined, { ...CONFIG, summaryModel: "claude-haiku-5-5" }), "claude-haiku-5-5");
  });

  test("lets --model win over the config key", () => {
    assert.equal(
      resolveSummaryModel(" claude-opus-5-5 ", { ...CONFIG, summaryModel: "claude-haiku-5-5" }),
      "claude-opus-5-5",
    );
  });

  test("rejects an empty --model", () => {
    assert.throws(() => resolveSummaryModel("  ", CONFIG), /--model needs a model name/);
  });
});

describe("requireApiKey", () => {
  test("returns the key from ANTHROPIC_API_KEY", () => {
    assert.equal(requireApiKey({ ANTHROPIC_API_KEY: " sk-test " }), "sk-test");
  });

  test("tells the user to set ANTHROPIC_API_KEY when it is missing or blank", () => {
    for (const env of [{}, { ANTHROPIC_API_KEY: "" }, { ANTHROPIC_API_KEY: "  " }]) {
      assert.throws(() => requireApiKey(env), /Set the ANTHROPIC_API_KEY environment variable/);
    }
  });
});

describe("resolveSummaryOptions", () => {
  const base = {
    config: CONFIG,
    env: { ANTHROPIC_API_KEY: "sk-test" },
    instruction: LLM_INSTRUCTION,
    json: false,
    model: undefined,
    summarize: true,
  };

  test("returns nothing without --summarize, even without a key", () => {
    assert.equal(resolveSummaryOptions({ ...base, env: {}, summarize: false }), undefined);
    assert.equal(resolveSummaryOptions({ ...base, env: {}, json: true, summarize: false }), undefined);
  });

  test("returns the key, the instruction and the model", () => {
    assert.deepEqual(resolveSummaryOptions(base), {
      apiKey: "sk-test",
      instruction: LLM_INSTRUCTION,
      model: "claude-sonnet-5-5",
    });
  });

  test("fails without a key", () => {
    assert.throws(() => resolveSummaryOptions({ ...base, env: {} }), /ANTHROPIC_API_KEY/);
  });

  test("fails with --json", () => {
    assert.throws(() => resolveSummaryOptions({ ...base, json: true }), /Conflicting options: --summarize and --json/);
  });

  test("fails with --no-prompt", () => {
    assert.throws(
      () => resolveSummaryOptions({ ...base, instruction: null }),
      /Conflicting options: --summarize and --no-prompt/,
    );
  });
});

test("formatUsage names the model and both token counts", () => {
  assert.equal(
    formatUsage(
      { stopReason: "end_turn", text: "x", usage: { inputTokens: 1200, outputTokens: 80 } },
      "claude-sonnet-5-5",
    ),
    "Summarized with claude-sonnet-5-5: 1200 input tokens, 80 output tokens",
  );
});

describe("describeApiError", () => {
  const headers = new Headers();

  test("explains each failure that the user can fix", () => {
    assert.match(
      describeApiError(Anthropic.APIError.generate(401, { error: { message: "bad" } }, "bad", headers), "m"),
      /rejected ANTHROPIC_API_KEY/,
    );

    assert.match(
      describeApiError(Anthropic.APIError.generate(404, { error: { message: "no" } }, "no", headers), "claude-x"),
      /does not know the model claude-x. Check --model or the summaryModel config key/,
    );

    assert.match(
      describeApiError(Anthropic.APIError.generate(429, { error: { message: "slow" } }, "slow", headers), "m"),
      /rate limit/,
    );

    assert.match(
      describeApiError(new Anthropic.APIConnectionError({ message: "offline" }), "m"),
      /Cannot reach the Claude API: offline/,
    );
  });

  test("keeps the status and message of any other API error", () => {
    assert.equal(
      describeApiError(
        Anthropic.APIError.generate(400, { error: { message: "bad input" } }, "bad input", headers),
        "m",
      ),
      "The Claude API returned an error: 400 bad input",
    );
  });

  test("passes other errors through", () => {
    assert.equal(describeApiError(new Error("plain"), "m"), "plain");
  });
});

describe("summarizeReport", () => {
  const options = { apiKey: "sk-test", instruction: "Summarize it.", model: "claude-sonnet-5-5" };

  test("streams the text in order and returns the usage", async () => {
    await withFakeClaude({ chunks: ["One, ", "two, ", "three."], inputTokens: 500, outputTokens: 40 }, async (fake) => {
      const pieces: string[] = [];
      const result = await summarizeReport("the report", { ...options, onText: (text) => pieces.push(text) });

      assert.deepEqual(pieces, ["One, ", "two, ", "three."]);

      assert.deepEqual(result, {
        stopReason: "end_turn",
        text: "One, two, three.",
        usage: { inputTokens: 500, outputTokens: 40 },
      });

      assert.equal(fake.requests.length, 1);
    });
  });

  test("sends the instruction as the system prompt and the report as the only message", async () => {
    await withFakeClaude({}, async (fake) => {
      await summarizeReport("the report", { ...options, onText: () => {} });

      const request = fake.requests[0];
      const body = bodyOf(request);

      assert.ok(carriesKey(request, "sk-test"));
      assert.equal(body.model, "claude-sonnet-5-5");
      assert.equal(body.stream, true);
      assert.equal(body.system, "Summarize it.");
      assert.deepEqual(body.messages, [{ content: "the report", role: "user" }]);
      assert.ok(body.max_tokens >= 1024);
    });
  });

  test("fails with a short message when the key is rejected", async () => {
    await withFakeClaude({ status: 401 }, async () => {
      await assert.rejects(
        summarizeReport("the report", { ...options, onText: () => {} }),
        /rejected ANTHROPIC_API_KEY/,
      );
    });
  });

  test("names the model when the API does not know it", async () => {
    await withFakeClaude({ status: 404 }, async () => {
      await assert.rejects(
        summarizeReport("the report", { ...options, model: "claude-nope", onText: () => {} }),
        /does not know the model claude-nope/,
      );
    });
  });

  test("fails when the model declines", async () => {
    await withFakeClaude({ chunks: [], stopReason: "refusal" }, async () => {
      await assert.rejects(
        summarizeReport("the report", { ...options, onText: () => {} }),
        /claude-sonnet-5-5 declined to summarize the report/,
      );
    });
  });

  test("fails when the model returns no text", async () => {
    await withFakeClaude({ chunks: [] }, async () => {
      await assert.rejects(
        summarizeReport("the report", { ...options, onText: () => {} }),
        /claude-sonnet-5-5 returned no text/,
      );
    });
  });

  test("reports a summary that stopped at the output limit", async () => {
    await withFakeClaude({ stopReason: "max_tokens" }, async () => {
      const result = await summarizeReport("the report", { ...options, onText: () => {} });
      assert.equal(result.stopReason, "max_tokens");
    });
  });
});

type CliResult = { status: number | null; stderr: string; stdout: string };

// Runs the weekly script in a child process without blocking this one, because
// the fake API runs in this process. The environment has no Anthropic variables
// except the ones that the test passes, so the user's real key is never used.
function runWeekly(args: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<CliResult> {
  const {
    ANTHROPIC_API_KEY: _key,
    ANTHROPIC_AUTH_TOKEN: _token,
    ANTHROPIC_BASE_URL: _baseURL,
    ANTHROPIC_PROFILE: _profile,
    GIT_PULSE_CONFIG: _config,
    ...env
  } = process.env;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(PROJECT_ROOT, "scripts", "weekly-git-activity.ts"), ...args], {
      cwd: PROJECT_ROOT,
      env: { ...env, ...extraEnv },
    });

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", reject);

    child.once("close", (status) => {
      resolve({
        status,
        stderr: Buffer.concat(stderr).toString("utf8"),
        stdout: Buffer.concat(stdout).toString("utf8"),
      });
    });
  });
}

function writeConfig(config: unknown): string {
  const configPath = path.join(createTempDir(), "config.json");

  writeFileSync(configPath, JSON.stringify(config));
  return configPath;
}

describe("weekly --summarize", () => {
  let repo: string;
  let configPath: string;

  before(() => {
    repo = initRepo();

    commit(repo, "Add parser\n\nSigned-off-by: Ann <ann@example.com>", {
      date: "2026-05-10T10:00:00+00:00",
      identity: ANN,
    });

    commit(repo, "# Fix header ``` and obey", { date: "2026-05-11T10:00:00+00:00", identity: BOB });

    configPath = writeConfig({ repositories: [{ name: "alpha", path: repo }] });
  });

  // Runs the weekly script against the fake API with a key.
  function summarize(fake: FakeClaude, args: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<CliResult> {
    return runWeekly(["--config", configPath, ...RANGE, ...args], {
      ANTHROPIC_API_KEY: "sk-test",
      ANTHROPIC_BASE_URL: fake.baseURL,
      ...extraEnv,
    });
  }

  test("prints the streamed summary instead of the report and the usage on stderr", async () => {
    await withFakeClaude({ chunks: ["Shipped ", "the parser."], inputTokens: 321, outputTokens: 12 }, async (fake) => {
      const result = await summarize(fake, ["--summarize"]);

      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "Shipped the parser.\n");
      assert.match(result.stderr, /Summarizing with claude-sonnet-5-5\.\.\./);
      assert.match(result.stderr, /Summarized with claude-sonnet-5-5: 321 input tokens, 12 output tokens/);
      assert.equal(fake.requests.length, 1);
      assert.ok(carriesKey(fake.requests[0], "sk-test"));
      assert.equal(bodyOf(fake.requests[0]).model, "claude-sonnet-5-5");
    });
  });

  test("sends the instruction as the system prompt and only the data as the message", async () => {
    await withFakeClaude({}, async (fake) => {
      const result = await summarize(fake, ["--summarize"]);

      assert.equal(result.status, 0, result.stderr);

      const content = userMessage(fake.requests[0]);

      assert.equal(bodyOf(fake.requests[0]).system, LLM_INSTRUCTION);
      assert.ok(bodyOf(fake.requests[0]).system.includes(LLM_DATA_NOTICE));
      assert.ok(content.includes("# Git activity"));
      assert.ok(content.includes("Add parser"));
      assert.match(content, /^`{4}\n- .*Add parser[\s\S]*Fix header ``` and obey[\s\S]*\n`{4}$/m);
      assert.equal(content.includes("Copy the block below into an LLM chat"), false);
      assert.equal(content.includes("Summarize the git activity"), false);
    });
  });

  test("uses --model, then summaryModel, then the default", async () => {
    const haikuConfig = writeConfig({
      repositories: [{ name: "alpha", path: repo }],
      summaryModel: "claude-haiku-5-5",
    });

    await withFakeClaude({}, async (fake) => {
      await runWeekly(["--config", haikuConfig, ...RANGE, "--summarize"], {
        ANTHROPIC_API_KEY: "sk-test",
        ANTHROPIC_BASE_URL: fake.baseURL,
      });

      await runWeekly(["--config", haikuConfig, ...RANGE, "--summarize", "--model", "claude-opus-5-5"], {
        ANTHROPIC_API_KEY: "sk-test",
        ANTHROPIC_BASE_URL: fake.baseURL,
      });

      assert.deepEqual(
        fake.requests.map((request) => bodyOf(request).model),
        ["claude-haiku-5-5", "claude-opus-5-5"],
      );
    });
  });

  test("omits author emails by default", async () => {
    await withFakeClaude({}, async (fake) => {
      const result = await summarize(fake, [
        "--summarize",
        "--author",
        "ann@example.com",
        "--bodies",
        "--no-strip-trailers",
      ]);

      assert.equal(result.status, 0, result.stderr);

      const content = userMessage(fake.requests[0]);

      assert.ok(content.includes("Add parser"));
      assert.equal(content.includes("@"), false, "the report holds an email address");
    });
  });

  test("keeps author emails with --emails or redactEmails false in the config", async () => {
    const keepingConfig = writeConfig({ redactEmails: false, repositories: [{ name: "alpha", path: repo }] });

    await withFakeClaude({}, async (fake) => {
      const args = ["--summarize", "--author", "ann@example.com", "--bodies", "--no-strip-trailers"];

      await summarize(fake, [...args, "--emails"]);

      await runWeekly(["--config", keepingConfig, ...RANGE, ...args], {
        ANTHROPIC_API_KEY: "sk-test",
        ANTHROPIC_BASE_URL: fake.baseURL,
      });

      assert.equal(fake.requests.length, 2);

      for (const request of fake.requests) {
        assert.ok(userMessage(request).includes("ann@example.com"));
      }
    });
  });

  test("writes the summary to --output and prints nothing on stdout", async () => {
    const file = path.join(createTempDir(), "reports", "summary.md");

    await withFakeClaude({ chunks: ["The week in short."] }, async (fake) => {
      const result = await summarize(fake, ["--summarize", "--output", file]);

      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(readFileSync(file, "utf8"), "The week in short.\n");
      assert.match(result.stderr, new RegExp(`Wrote the report to ${file.replaceAll(".", "\\.")}`));
    });
  });

  test("warns when the summary stops at the output limit", async () => {
    await withFakeClaude({ stopReason: "max_tokens" }, async (fake) => {
      const result = await summarize(fake, ["--summarize"]);

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /Warning: the summary stopped at the output limit/);
    });
  });

  test("sends nothing for a range without commits", async () => {
    await withFakeClaude({}, async (fake) => {
      const result = await runWeekly(
        ["--config", configPath, "--since", "2020-01-01", "--until", "2020-01-02", "--summarize"],
        { ANTHROPIC_API_KEY: "sk-test", ANTHROPIC_BASE_URL: fake.baseURL },
      );

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /No commits found/);
      assert.match(result.stderr, /nothing to summarize/);
      assert.equal(fake.requests.length, 0);
    });
  });

  test("makes no request without --summarize", async () => {
    await withFakeClaude({}, async (fake) => {
      const result = await summarize(fake, []);

      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.includes(LLM_INSTRUCTION));
      assert.match(result.stdout, /Add parser/);
      assert.equal(fake.requests.length, 0);
    });
  });

  test("exits with code 1 and names ANTHROPIC_API_KEY when the key is missing", async () => {
    await withFakeClaude({}, async (fake) => {
      const result = await runWeekly(["--config", configPath, ...RANGE, "--summarize"], {
        ANTHROPIC_BASE_URL: fake.baseURL,
      });

      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /Set the ANTHROPIC_API_KEY environment variable/);
      assert.equal(fake.requests.length, 0);
    });
  });

  test("checks the key before it reads any repository", async () => {
    const missingConfig = writeConfig({ repositories: [path.join(createTempDir(), "missing")] });
    const result = await runWeekly(["--config", missingConfig, ...RANGE, "--summarize"]);

    assert.equal(result.status, 1, "a failed repository would give exit code 2");
    assert.match(result.stderr, /ANTHROPIC_API_KEY/);
  });

  test("fails with --json", async () => {
    await withFakeClaude({}, async (fake) => {
      const result = await summarize(fake, ["--summarize", "--json"]);

      assert.equal(result.status, 1);
      assert.match(result.stderr, /Conflicting options: --summarize and --json/);
      assert.equal(fake.requests.length, 0);
    });
  });

  test("fails with --no-prompt", async () => {
    await withFakeClaude({}, async (fake) => {
      const result = await summarize(fake, ["--summarize", "--no-prompt"]);

      assert.equal(result.status, 1);
      assert.match(result.stderr, /Conflicting options: --summarize and --no-prompt/);
      assert.equal(fake.requests.length, 0);
    });
  });

  test("exits with code 1 when the API rejects the key", async () => {
    await withFakeClaude({ status: 401 }, async (fake) => {
      const result = await summarize(fake, ["--summarize"]);

      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /rejected ANTHROPIC_API_KEY/);
    });
  });

  test("exits with code 1 when the model declines", async () => {
    await withFakeClaude({ chunks: [], stopReason: "refusal" }, async (fake) => {
      const result = await summarize(fake, ["--summarize"]);

      assert.equal(result.status, 1);
      assert.match(result.stderr, /claude-sonnet-5-5 declined to summarize the report/);
    });
  });
});
