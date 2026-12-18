// Minimal GitHub REST client for the admin editor. Every request bypasses the
// browser cache: stale answers here are exactly the desync we're avoiding.
import { REPO } from './config';

const API = `https://api.github.com/repos/${REPO.owner}/${REPO.name}`;

export class GitHubError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function gh(token: string, path: string, init: RequestInit = {}, accept = 'application/vnd.github+json') {
  const res = await fetch(API + path, {
    ...init,
    cache: 'no-store',
    headers: {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).message ?? detail; } catch { /* not JSON */ }
    throw new GitHubError(res.status, `GitHub ${res.status}: ${detail}`);
  }
  return res;
}

/** SHA of the newest commit on the deploy branch. */
export async function headSha(token: string): Promise<string> {
  const res = await gh(token, `/commits/${REPO.branch}`, {}, 'application/vnd.github.sha');
  return (await res.text()).trim();
}

const decodeB64 = (b64: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

/** A file's text as of commit `ref`. */
export async function readFile(token: string, path: string, ref: string): Promise<string> {
  const res = await gh(token, `/contents/${path}?ref=${ref}`);
  return decodeB64((await res.json()).content);
}

/**
 * Commits new versions of `files` on top of commit `base` as a single commit,
 * then moves the deploy branch to it. Moving the branch is refused (422, "not
 * a fast forward") if anything else was committed after `base`, so edits never
 * silently overwrite changes made elsewhere. Resolves to the new commit's SHA.
 */
export async function commitFiles(
  token: string, base: string, files: Array<{ path: string; text: string }>, message: string,
): Promise<string> {
  const post = async (path: string, body: unknown) =>
    (await gh(token, path, { method: 'POST', body: JSON.stringify(body) })).json();

  const baseCommit = await (await gh(token, `/git/commits/${base}`)).json();
  const tree = await post('/git/trees', {
    base_tree: baseCommit.tree.sha,
    tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.text })),
  });
  const commit = await post('/git/commits', { message, tree: tree.sha, parents: [base] });
  await gh(token, `/git/refs/heads/${REPO.branch}`, {
    method: 'PATCH',
    body: JSON.stringify({ sha: commit.sha, force: false }),
  });
  return commit.sha;
}

/**
 * Whether the deploy workflow for `sha` failed. Returns null when unknown:
 * no run yet, or the token lacks the optional "Actions: read" permission.
 */
export async function deployFailed(token: string, sha: string): Promise<boolean | null> {
  try {
    const res = await gh(token, `/actions/runs?head_sha=${sha}&per_page=10`);
    const runs: Array<{ status: string; conclusion: string | null }> = (await res.json()).workflow_runs;
    if (!runs.length) return null;
    return runs.some((r) => r.status === 'completed' && r.conclusion !== 'success' && r.conclusion !== 'skipped');
  } catch {
    return null;
  }
}
