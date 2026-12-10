const SSH_PROTOCOLS = new Set(["ssh:", "git+ssh:"]);

// Removes credentials embedded in a remote URL, such as the token in
// https://user:ghp_xxx@github.com/org/repo.git. The user name of an ssh://
// URL is kept, because it is a login name like "git", not a secret. An SCP
// style remote (git@github.com:org/repo.git) does not parse as a URL and is
// returned unchanged.
export function sanitizeRemoteUrl(url: string): string {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return url.replace(/\/\/[^/]*@/, "//");
  }

  if (!parsed.username && !parsed.password) {
    return url;
  }

  parsed.password = "";

  if (!SSH_PROTOCOLS.has(parsed.protocol)) {
    parsed.username = "";
  }

  return parsed.toString();
}
