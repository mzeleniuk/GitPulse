import assert from "node:assert/strict";
import { test } from "node:test";

import {
  normalizeAuthorFilter,
  resolveCliAuthor,
} from "../scripts/git-activity";

test("a string is trimmed and kept as a regex", () => {
  assert.equal(
    normalizeAuthorFilter("  me@example.com|My Name  "),
    "me@example.com|My Name",
  );
});

test("a blank string or a missing value means no filter", () => {
  assert.equal(normalizeAuthorFilter(""), undefined);
  assert.equal(normalizeAuthorFilter("   "), undefined);
  assert.equal(normalizeAuthorFilter(undefined), undefined);
});

test("an array is joined with an extended regex alternation", () => {
  assert.equal(
    normalizeAuthorFilter(["Ann <ann@example.com>", "Bob"]),
    "Ann <ann@example\\.com>|Bob",
  );
});

test("an empty array means no filter", () => {
  assert.equal(normalizeAuthorFilter([]), undefined);
});

test("array entries that are blank or not strings are dropped", () => {
  const entries = [" Ann ", "", "   ", 42, null] as unknown as string[];

  assert.equal(normalizeAuthorFilter(entries), "Ann");
  assert.equal(normalizeAuthorFilter(["", "  "]), undefined);
});

test("array entries escape every regex metacharacter", () => {
  const entry = "a.b+c(d)e[f]g{h}i*j?k|l^m$n\\o";

  assert.equal(
    normalizeAuthorFilter([entry]),
    "a\\.b\\+c\\(d\\)e\\[f\\]g\\{h\\}i\\*j\\?k\\|l\\^m\\$n\\\\o",
  );
});

test("an escaped entry matches only itself", () => {
  const entry = "John (Work) <john+git@example.com>";
  const pattern = new RegExp(`^(?:${normalizeAuthorFilter([entry])})$`);

  assert.equal(pattern.test(entry), true);
  assert.equal(pattern.test("John Work <johngit@example.com>"), false);
  assert.equal(pattern.test("John (Work) <john+git@exampleXcom>"), false);
});

test("no --author value means no filter", () => {
  assert.equal(resolveCliAuthor(undefined), undefined);
  assert.equal(resolveCliAuthor([]), undefined);
});

test("one --author value stays a regex", () => {
  assert.equal(
    resolveCliAuthor(["me@example.com|My Name"]),
    "me@example.com|My Name",
  );
});

test("repeated --author values are literal", () => {
  assert.equal(
    resolveCliAuthor(["me+git@example.com", "My Name (Work)"]),
    "me\\+git@example\\.com|My Name \\(Work\\)",
  );
});
