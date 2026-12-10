import assert from "node:assert/strict";
import { test } from "node:test";

import { FIELD_SEP, parseGitLog, RECORD_SEP } from "../scripts/git-activity";

function record(...fields: string[]): string {
  return `${fields.join(FIELD_SEP)}${RECORD_SEP}`;
}

const HASH_A = "a".repeat(40);
const HASH_B = "b".repeat(40);

test("empty output has no commits", () => {
  assert.deepEqual(parseGitLog("", false), []);
  assert.deepEqual(parseGitLog("", true), []);
  assert.deepEqual(parseGitLog("\n\n", true), []);
});

test("parses every field of a record without a body", () => {
  const output = record(
    HASH_A,
    "aaaaaaa",
    "Ann",
    "ann@example.com",
    "2026-05-20T10:00:00+00:00",
    "Add parser",
  );

  assert.deepEqual(parseGitLog(output, false), [
    {
      authorEmail: "ann@example.com",
      authorName: "Ann",
      date: "2026-05-20T10:00:00+00:00",
      hash: HASH_A,
      shortHash: "aaaaaaa",
      subject: "Add parser",
    },
  ]);
});

test("parses several records separated by newlines", () => {
  const output = [
    record(HASH_A, "aaaaaaa", "Ann", "a@x.test", "2026-05-20", "First"),
    record(HASH_B, "bbbbbbb", "Bob", "b@x.test", "2026-05-21", "Second"),
  ].join("\n");

  const commits = parseGitLog(output, false);

  assert.deepEqual(
    commits.map((commit) => commit.subject),
    ["First", "Second"],
  );
});

test("ignores the body field when bodies are not requested", () => {
  const output = record(
    HASH_A,
    "aaaaaaa",
    "Ann",
    "a@x.test",
    "2026-05-20",
    "Subject",
    "Body text",
  );

  const [commit] = parseGitLog(output, false);

  assert.equal(commit?.body, undefined);
  assert.equal("body" in (commit ?? {}), false);
});

test("keeps a trimmed body when bodies are requested", () => {
  const output = record(
    HASH_A,
    "aaaaaaa",
    "Ann",
    "a@x.test",
    "2026-05-20",
    "Subject",
    "\nBody text\n\n",
  );

  assert.equal(parseGitLog(output, true)[0]?.body, "Body text");
});

test("omits the body key when the body is empty", () => {
  const output = record(
    HASH_A,
    "aaaaaaa",
    "Ann",
    "a@x.test",
    "2026-05-20",
    "Subject",
    "\n",
  );

  const [commit] = parseGitLog(output, true);

  assert.ok(commit);
  assert.equal("body" in commit, false);
});

test("keeps blank lines inside a body", () => {
  const body = "First paragraph\n\nSecond paragraph\n\n\nThird paragraph";

  const output = record(
    HASH_A,
    "aaaaaaa",
    "Ann",
    "a@x.test",
    "2026-05-20",
    "Subject",
    body,
  );

  assert.equal(parseGitLog(output, true)[0]?.body, body);
});

test("a field separator inside a body stays in the body", () => {
  const output = record(
    HASH_A,
    "aaaaaaa",
    "Ann",
    "a@x.test",
    "2026-05-20",
    "Subject",
    "left",
    "right",
  );

  assert.equal(parseGitLog(output, true)[0]?.body, `left${FIELD_SEP}right`);
});

test("missing trailing fields become empty strings", () => {
  const [commit] = parseGitLog(record(HASH_A, "aaaaaaa", "Ann"), false);

  assert.deepEqual(commit, {
    authorEmail: "",
    authorName: "Ann",
    date: "",
    hash: HASH_A,
    shortHash: "aaaaaaa",
    subject: "",
  });
});

test("drops records without a hash", () => {
  const output = [
    record("", "", "Ann", "a@x.test", "2026-05-20", "No hash"),
    record(HASH_B, "bbbbbbb", "Bob", "b@x.test", "2026-05-21", "Kept"),
  ].join("\n");

  assert.deepEqual(
    parseGitLog(output, false).map((commit) => commit.subject),
    ["Kept"],
  );
});
