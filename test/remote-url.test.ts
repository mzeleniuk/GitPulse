import assert from "node:assert/strict";
import { test } from "node:test";

import { sanitizeRemoteUrl } from "../scripts/remote-url";

test("HTTPS user and token are removed", () => {
  assert.equal(
    sanitizeRemoteUrl("https://user:ghp_secret@github.com/org/repo.git"),
    "https://github.com/org/repo.git",
  );
});

test("HTTPS token used as the user name is removed", () => {
  assert.equal(
    sanitizeRemoteUrl("https://ghp_secret@github.com/org/repo.git"),
    "https://github.com/org/repo.git",
  );
});

test("HTTPS remote without credentials is unchanged", () => {
  const url = "https://github.com/org/repo.git";
  assert.equal(sanitizeRemoteUrl(url), url);
});

test("SCP style SSH remote is unchanged", () => {
  const url = "git@github.com:org/repo.git";
  assert.equal(sanitizeRemoteUrl(url), url);
});

test("ssh URL keeps the user name and drops the password", () => {
  assert.equal(
    sanitizeRemoteUrl("ssh://git@github.com/org/repo.git"),
    "ssh://git@github.com/org/repo.git",
  );
  assert.equal(
    sanitizeRemoteUrl("ssh://git:secret@github.com/org/repo.git"),
    "ssh://git@github.com/org/repo.git",
  );
});

test("local path remotes are unchanged", () => {
  assert.equal(sanitizeRemoteUrl("/home/me/repo"), "/home/me/repo");
  assert.equal(sanitizeRemoteUrl("../repo"), "../repo");
});

test("not parseable value has credentials stripped", () => {
  assert.equal(
    sanitizeRemoteUrl("https://user:p@ss@[bad/repo.git"),
    "https://[bad/repo.git",
  );
});
