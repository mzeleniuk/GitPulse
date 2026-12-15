import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { commitUrlBuilder, remoteToWebUrl, sanitizeRemoteUrl } from "../scripts/remote-url.ts";

test("HTTPS user and token are removed", () => {
  assert.equal(sanitizeRemoteUrl("https://user:ghp_secret@github.com/org/repo.git"), "https://github.com/org/repo.git");
});

test("HTTPS token used as the user name is removed", () => {
  assert.equal(sanitizeRemoteUrl("https://ghp_secret@github.com/org/repo.git"), "https://github.com/org/repo.git");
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
  assert.equal(sanitizeRemoteUrl("ssh://git@github.com/org/repo.git"), "ssh://git@github.com/org/repo.git");
  assert.equal(sanitizeRemoteUrl("ssh://git:secret@github.com/org/repo.git"), "ssh://git@github.com/org/repo.git");
});

test("local path remotes are unchanged", () => {
  assert.equal(sanitizeRemoteUrl("/home/me/repo"), "/home/me/repo");
  assert.equal(sanitizeRemoteUrl("../repo"), "../repo");
});

test("not parseable value has credentials stripped", () => {
  assert.equal(sanitizeRemoteUrl("https://user:p@ss@[bad/repo.git"), "https://[bad/repo.git");
});

const HASH = "0123456789abcdef0123456789abcdef01234567";

describe("remoteToWebUrl", () => {
  test("GitHub SCP, ssh and HTTPS remotes give the same web URL", () => {
    for (const remote of [
      "git@github.com:org/repo.git",
      "ssh://git@github.com/org/repo.git",
      "https://github.com/org/repo.git",
    ]) {
      assert.equal(remoteToWebUrl(remote), "https://github.com/org/repo", remote);
    }
  });

  test("a remote without .git, with a trailing slash or with http works", () => {
    for (const remote of [
      "https://github.com/org/repo",
      "https://github.com/org/repo/",
      "https://github.com/org/repo.git/",
      "http://github.com/org/repo.git",
      "git://github.com/org/repo.git",
      "git@github.com:/org/repo.git",
    ]) {
      assert.equal(remoteToWebUrl(remote), "https://github.com/org/repo", remote);
    }
  });

  test("the host is matched in lower case", () => {
    assert.equal(remoteToWebUrl("git@GitHub.com:org/repo.git"), "https://github.com/org/repo");
    assert.equal(remoteToWebUrl("ssh://git@GitHub.com/org/repo.git"), "https://github.com/org/repo");
  });

  test("an ssh port does not reach the web URL", () => {
    assert.equal(remoteToWebUrl("ssh://git@github.com:22/org/repo.git"), "https://github.com/org/repo");
    assert.equal(remoteToWebUrl("ssh://git@ssh.github.com:443/org/repo.git"), "https://github.com/org/repo");
  });

  test("credentials in the remote never reach the web URL", () => {
    assert.equal(remoteToWebUrl("https://user:ghp_secret@github.com/org/repo.git"), "https://github.com/org/repo");
  });

  test("GitLab keeps the groups of a nested path", () => {
    assert.equal(remoteToWebUrl("git@gitlab.com:org/team/repo.git"), "https://gitlab.com/org/team/repo");
    assert.equal(remoteToWebUrl("https://gitlab.com/org/team/sub/repo.git"), "https://gitlab.com/org/team/sub/repo");
  });

  test("Bitbucket remotes give a web URL", () => {
    assert.equal(remoteToWebUrl("git@bitbucket.org:org/repo.git"), "https://bitbucket.org/org/repo");
    assert.equal(remoteToWebUrl("https://user@bitbucket.org/org/repo.git"), "https://bitbucket.org/org/repo");
  });

  test("Azure DevOps HTTPS, SSH and ssh:// remotes give the same web URL", () => {
    for (const remote of [
      "https://dev.azure.com/org/project/_git/repo",
      "https://org@dev.azure.com/org/project/_git/repo",
      "https://user:pat_secret@dev.azure.com/org/project/_git/repo",
      "git@ssh.dev.azure.com:v3/org/project/repo",
      "ssh://git@ssh.dev.azure.com/v3/org/project/repo",
      "ssh://git@ssh.dev.azure.com:22/v3/org/project/repo",
    ]) {
      assert.equal(remoteToWebUrl(remote), "https://dev.azure.com/org/project/_git/repo", remote);
    }
  });

  test("Azure DevOps keeps an encoded space in the project and accepts a missing project", () => {
    assert.equal(
      remoteToWebUrl("https://dev.azure.com/org/My Project/_git/repo"),
      "https://dev.azure.com/org/My%20Project/_git/repo",
    );

    assert.equal(
      remoteToWebUrl("git@ssh.dev.azure.com:v3/org/My%20Project/repo"),
      "https://dev.azure.com/org/My%20Project/_git/repo",
    );

    assert.equal(remoteToWebUrl("https://dev.azure.com/org/_git/repo"), "https://dev.azure.com/org/_git/repo");
  });

  test("an Azure DevOps remote with the wrong shape has no web URL", () => {
    for (const remote of [
      "https://dev.azure.com/org",
      "https://dev.azure.com/org/project/repo",
      "https://dev.azure.com/org/project/_git",
      "git@ssh.dev.azure.com:v3/org/project",
      "git@ssh.dev.azure.com:v3/org/project/repo/extra",
      "git@ssh.dev.azure.com:org/project/repo",
      "https://org.visualstudio.com/project/_git/repo",
    ]) {
      assert.equal(remoteToWebUrl(remote), undefined, remote);
    }
  });

  test("an unknown host has no web URL", () => {
    assert.equal(remoteToWebUrl("git@git.example.com:org/repo.git"), undefined);
    assert.equal(remoteToWebUrl("https://gitlab.example.com/org/team/repo.git"), undefined);
    assert.equal(remoteToWebUrl("https://notgithub.com/org/repo.git"), undefined);
    assert.equal(remoteToWebUrl("https://github.com.example.com/org/repo.git"), undefined);
  });

  test("a local path or an unsupported URL has no web URL", () => {
    for (const remote of [
      "",
      "/home/me/repo",
      "../repo",
      "file:///srv/repo.git",
      "https://github.com",
      "https://[bad",
    ]) {
      assert.equal(remoteToWebUrl(remote), undefined, remote);
    }
  });
});

describe("commitUrlBuilder", () => {
  test("GitHub and GitLab use /commit/ and Bitbucket uses /commits/", () => {
    assert.equal(commitUrlBuilder("git@github.com:org/repo.git")?.(HASH), `https://github.com/org/repo/commit/${HASH}`);

    assert.equal(
      commitUrlBuilder("https://gitlab.com/org/team/repo.git")?.(HASH),
      `https://gitlab.com/org/team/repo/commit/${HASH}`,
    );

    assert.equal(
      commitUrlBuilder("git@bitbucket.org:org/repo.git")?.(HASH),
      `https://bitbucket.org/org/repo/commits/${HASH}`,
    );
  });

  test("Azure DevOps uses /commit/", () => {
    assert.equal(
      commitUrlBuilder("git@ssh.dev.azure.com:v3/org/project/repo")?.(HASH),
      `https://dev.azure.com/org/project/_git/repo/commit/${HASH}`,
    );

    assert.equal(
      commitUrlBuilder("https://org@dev.azure.com/org/project/_git/repo")?.(HASH),
      `https://dev.azure.com/org/project/_git/repo/commit/${HASH}`,
    );
  });

  test("a host that is not known has no link without a template", () => {
    assert.equal(commitUrlBuilder("git@git.example.com:org/repo.git"), undefined);
    assert.equal(commitUrlBuilder("/srv/repo.git"), undefined);
    assert.equal(commitUrlBuilder(undefined), undefined);
  });

  test("a template links a self-hosted GitLab with a nested group path", () => {
    const template = "https://gitlab.example.com/{path}/-/commit/{hash}";

    for (const remote of [
      "git@gitlab.example.com:group/subgroup/repo.git",
      "ssh://git@gitlab.example.com:2222/group/subgroup/repo.git",
      "https://gitlab.example.com/group/subgroup/repo.git",
    ]) {
      assert.equal(
        commitUrlBuilder(remote, template)?.(HASH),
        `https://gitlab.example.com/group/subgroup/repo/-/commit/${HASH}`,
        remote,
      );
    }
  });

  test("a template wins over a known host", () => {
    assert.equal(
      commitUrlBuilder("git@github.com:org/repo.git", "https://mirror.example.com/{path}/commit/{hash}")?.(HASH),
      `https://mirror.example.com/org/repo/commit/${HASH}`,
    );
  });

  test("a template without {path} needs no remote", () => {
    assert.equal(
      commitUrlBuilder(undefined, "https://git.example.com/app/commit/{hash}")?.(HASH),
      `https://git.example.com/app/commit/${HASH}`,
    );
    assert.equal(
      commitUrlBuilder("/srv/repo.git", "https://git.example.com/app/commit/{hash}")?.(HASH),
      `https://git.example.com/app/commit/${HASH}`,
    );
  });

  test("a template with {path} has no link when the remote has no path", () => {
    assert.equal(commitUrlBuilder(undefined, "https://git.example.com/{path}/commit/{hash}"), undefined);
    assert.equal(commitUrlBuilder("/srv/repo.git", "https://git.example.com/{path}/commit/{hash}"), undefined);
  });

  test("a template fills every placeholder once and does not read $ patterns", () => {
    assert.equal(
      commitUrlBuilder("https://git.example.com/a$&b/repo.git", "https://x.example.com/{path}/{hash}?h={hash}")?.(HASH),
      `https://x.example.com/a$&b/repo/${HASH}?h=${HASH}`,
    );
  });
});
