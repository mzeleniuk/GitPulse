import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { fenceCodeBlock, LLM_DATA_NOTICE, LLM_INSTRUCTION, resolveInstruction } from "../scripts/prompt.ts";
import { createTempDir } from "./helpers/git-repo.ts";

test("fenceCodeBlock uses four backticks by default", () => {
  assert.deepEqual(fenceCodeBlock(["- a"]), ["````", "- a", "````"]);
});

test("fenceCodeBlock outgrows backtick runs in the text", () => {
  const lines = ["- 2026-05-20 abc # heading ``` and ````` more"];
  const [open, , close] = fenceCodeBlock(lines);

  assert.equal(open, "``````");
  assert.equal(close, open);
});

function promptFile(content: string): string {
  const file = path.join(createTempDir(), "prompt.txt");

  writeFileSync(file, content);
  return file;
}

const CONFIG = { repositories: [] };

test("the instruction is the built-in text without a prompt option or config key", () => {
  assert.equal(resolveInstruction({ config: CONFIG, prompt: undefined, promptFile: undefined }), LLM_INSTRUCTION);
  assert.equal(resolveInstruction({ config: CONFIG, prompt: true, promptFile: undefined }), LLM_INSTRUCTION);
});

test("--no-prompt removes the instruction", () => {
  assert.equal(resolveInstruction({ config: CONFIG, prompt: false, promptFile: undefined }), null);
  assert.equal(
    resolveInstruction({ config: { ...CONFIG, prompt: "Custom" }, prompt: false, promptFile: undefined }),
    null,
  );
});

test("the config prompt replaces the task and keeps the data notice", () => {
  assert.equal(
    resolveInstruction({
      config: { ...CONFIG, prompt: "  Write a haiku.\n" },
      prompt: undefined,
      promptFile: undefined,
    }),
    `Write a haiku.\n\n${LLM_DATA_NOTICE}`,
  );
});

test("--prompt-file replaces the task and wins over the config prompt", () => {
  const file = promptFile("\nList the risks.\nBe brief.\n\n");

  assert.equal(
    resolveInstruction({ config: { ...CONFIG, prompt: "Config text" }, prompt: undefined, promptFile: file }),
    `List the risks.\nBe brief.\n\n${LLM_DATA_NOTICE}`,
  );
});

test("--prompt-file fails for a missing or empty file and names the path", () => {
  const missing = path.join(createTempDir(), "missing.txt");
  const empty = promptFile("  \n");

  assert.throws(() => resolveInstruction({ config: CONFIG, prompt: undefined, promptFile: missing }), {
    message: `Prompt file not found: ${missing}`,
  });

  assert.throws(() => resolveInstruction({ config: CONFIG, prompt: undefined, promptFile: empty }), {
    message: `Prompt file is empty: ${empty}`,
  });
});

test("--no-prompt conflicts with --prompt-file", () => {
  assert.throws(
    () => resolveInstruction({ config: CONFIG, prompt: false, promptFile: promptFile("Text") }),
    /Conflicting options for the prompt: --no-prompt and --prompt-file/,
  );
});
