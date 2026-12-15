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

type RemoteLocation = { host: string; path: string };

type KnownRepo = { commitPath: string; webUrl: string };

const REMOTE_PROTOCOLS = new Set(["http:", "https:", "ssh:", "git+ssh:", "git:"]);

// An SCP style remote, such as git@github.com:org/repo.git. A value with
// "://" after the colon is a URL, and a local path has no host before a colon.
const SCP_REMOTE = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/;

type KnownHost = {
  commitPath: string;
  host: string;
  // Maps the path of the remote to the path of the repository on the web host,
  // or returns undefined when the remote path has the wrong shape.
  webPath: (remotePath: string) => string | undefined;
};

// An Azure DevOps HTTPS path is org/project/_git/repo, and the project may be
// left out. An SSH path is v3/org/project/repo.
const AZURE_HTTPS_PATH = /^[^/]+\/(?:[^/]+\/)?_git\/[^/]+$/;
const AZURE_SSH_PATH = /^v3\/([^/]+)\/([^/]+)\/([^/]+)$/;

const sameWebPath = (remotePath: string): string => remotePath;

const azureHttpsPath = (remotePath: string): string | undefined =>
  AZURE_HTTPS_PATH.test(remotePath) ? remotePath : undefined;

function azureSshPath(remotePath: string): string | undefined {
  const match = AZURE_SSH_PATH.exec(remotePath);
  return match ? `${match[1]}/${match[2]}/_git/${match[3]}` : undefined;
}

// The hosts whose web address GitPulse knows. commitPath goes between the
// repository URL and the commit hash. ssh.github.com is the host of GitHub
// SSH over port 443, and ssh.dev.azure.com is the SSH host of Azure DevOps.
// Other hosts need a webUrlTemplate in the config.
const KNOWN_HOSTS = new Map<string, KnownHost>([
  ["bitbucket.org", { commitPath: "/commits/", host: "bitbucket.org", webPath: sameWebPath }],
  ["dev.azure.com", { commitPath: "/commit/", host: "dev.azure.com", webPath: azureHttpsPath }],
  ["github.com", { commitPath: "/commit/", host: "github.com", webPath: sameWebPath }],
  ["gitlab.com", { commitPath: "/commit/", host: "gitlab.com", webPath: sameWebPath }],
  ["ssh.dev.azure.com", { commitPath: "/commit/", host: "dev.azure.com", webPath: azureSshPath }],
  ["ssh.github.com", { commitPath: "/commit/", host: "github.com", webPath: sameWebPath }],
]);

// Splits a remote into its host and repository path. The path has no leading
// slash and no .git suffix, and it keeps the groups of a nested path, such as
// group/subgroup/repo. Returns undefined for a local path or an unsupported URL.
function parseRemote(remote: string): RemoteLocation | undefined {
  const value = remote.trim();
  let host: string;
  let rawPath: string;

  if (value.includes("://")) {
    let parsed: URL;

    try {
      parsed = new URL(value);
    } catch {
      return undefined;
    }

    if (!REMOTE_PROTOCOLS.has(parsed.protocol)) return undefined;

    host = parsed.hostname;
    rawPath = parsed.pathname;
  } else {
    const match = SCP_REMOTE.exec(value);
    if (!match) return undefined;

    host = match[1] ?? "";
    rawPath = match[2] ?? "";
  }

  const repoPath = rawPath
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .replace(/^\/+/, "");

  return host && repoPath ? { host: host.toLowerCase(), path: repoPath } : undefined;
}

function findKnownRepo(remote: string): KnownRepo | undefined {
  const location = parseRemote(remote);
  const known = location && KNOWN_HOSTS.get(location.host);
  const webPath = location && known?.webPath(location.path);

  return known && webPath ? { commitPath: known.commitPath, webUrl: `https://${known.host}/${webPath}` } : undefined;
}

// Turns a remote into the web address of the repository, such as
// https://github.com/org/repo. Returns undefined for a host that GitPulse does
// not know. The result never has credentials, because only the host and the
// path of the remote are used.
export function remoteToWebUrl(remote: string): string | undefined {
  return findKnownRepo(remote)?.webUrl;
}

// Returns a function that maps a commit hash to its web address, or undefined
// when there is no address. A template wins over the known hosts. It has the
// placeholders {hash} and {path}, where {path} is the repository path of the
// remote, such as group/subgroup/repo.
export function commitUrlBuilder(
  remote: string | undefined,
  template?: string,
): ((hash: string) => string) | undefined {
  if (template !== undefined) {
    const location = remote === undefined ? undefined : parseRemote(remote);
    if (location === undefined && template.includes("{path}")) return undefined;

    return (hash) =>
      template.replace(/\{(hash|path)\}/g, (_, key: string) => (key === "hash" ? hash : (location?.path ?? "")));
  }

  const known = remote === undefined ? undefined : findKnownRepo(remote);
  return known ? (hash) => `${known.webUrl}${known.commitPath}${hash}` : undefined;
}
