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

function encodeB64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** A file's text plus its blob SHA (needed to update it without clobbering). */
export async function readFile(token: string, path: string) {
  const res = await gh(token, `/contents/${path}?ref=${REPO.branch}`);
  const json = await res.json();
  return { text: decodeB64(json.content) as string, sha: json.sha as string };
}

/**
 * Commits a new version of a file. GitHub rejects it (409) if the file changed
 * since `sha` was read, so concurrent edits are never silently overwritten.
 * Resolves to the new commit's SHA.
 */
export async function writeFile(token: string, path: string, text: string, sha: string, message: string) {
  const res = await gh(token, `/contents/${path}`, {
    method: 'PUT',
    body: JSON.stringify({ message, content: encodeB64(text), sha, branch: REPO.branch }),
  });
  return (await res.json()).commit.sha as string;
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
