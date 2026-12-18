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
  const res = await gh(token, `/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`);
  return decodeB64((await res.json()).content);
}

/** Names of the files in a repo folder as of commit `ref` ([] if it doesn't exist). */
export async function listDir(token: string, path: string, ref: string): Promise<string[]> {
  try {
    const res = await gh(token, `/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`);
    const entries: Array<{ type: string; name: string }> = await res.json();
    return Array.isArray(entries) ? entries.filter((e) => e.type === 'file').map((e) => e.name) : [];
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return [];
    throw err;
  }
}

/** One file in a commit: new text, new binary content (base64), or a deletion. */
export type FileChange =
  | { path: string; text: string }
  | { path: string; base64: string }
  | { path: string; delete: true };

/**
 * Commits `changes` on top of commit `base` as a single commit, then moves the
 * deploy branch to it. Moving the branch is refused (422, "not a fast forward")
 * if anything else was committed after `base`, so edits never silently
 * overwrite changes made elsewhere. Resolves to the new commit's SHA.
 */
export async function commitFiles(token: string, base: string, changes: FileChange[], message: string): Promise<string> {
  const post = async (path: string, body: unknown) =>
    (await gh(token, path, { method: 'POST', body: JSON.stringify(body) })).json();

  const tree = await Promise.all(changes.map(async (c) => {
    const entry = { path: c.path, mode: '100644', type: 'blob' };
    if ('delete' in c) return { ...entry, sha: null };
    if ('text' in c) return { ...entry, content: c.text };
    const blob = await post('/git/blobs', { content: c.base64, encoding: 'base64' });
    return { ...entry, sha: blob.sha };
  }));
  const baseCommit = await (await gh(token, `/git/commits/${base}`)).json();
  const newTree = await post('/git/trees', { base_tree: baseCommit.tree.sha, tree });
  const commit = await post('/git/commits', { message, tree: newTree.sha, parents: [base] });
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
