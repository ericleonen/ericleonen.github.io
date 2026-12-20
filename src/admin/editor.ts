// Admin editor: lets the site owner edit page content in place and commit the
// result straight to GitHub, which redeploys the site.
//
// This file is the core: password prompt, banner, saving, and staying in sync
// with the deploy. What's editable on a page comes from plugins (types.ts):
//   fields.ts  text fields marked with data-edit (home page)
//   work.ts    whole work entries, their images, adding and deleting them
//   cv.ts      the CV's parts and entries (cv.json), as small YAML blocks
//
// Loaded on demand (see AdminShortcut.astro), so visitors never download it.
//
// Two rules keep the page, the repo and the live site from drifting apart:
//   1. Editing is only allowed when this page was built from the newest commit
//      on the deploy branch. Otherwise the editor waits for the deploy to finish
//      and reloads onto the fresh build.
//   2. After a save, the editor locks until that commit is live, then reloads.
// So there is never more than one pending edit, and you always edit what's live.
import credentials from './credentials.json';
import { decryptSecret } from './crypto.js';
import { REPO } from './config';
import { GitHubError, commitFiles, deployFailed, headSha } from './github';
import { RESUME_KEY, TOKEN_KEY } from './session';
import { createFieldsPlugin } from './fields';
import { createWorkPlugin } from './work';
import { createCvPlugin } from './cv';
import { createNoteListPlugin, createNotePlugin } from './notes';
import type { EditorContext, EditorPlugin } from './types';
import { escapeHtml } from '../lib/workCard';

const POLL_MS = 8000;
const MAX_RELOADS = 3;
const DEV = import.meta.env.DEV;
const ACTIONS_URL = `https://github.com/${REPO.owner}/${REPO.name}/actions`;

type Phase = 'checking' | 'waiting' | 'editing' | 'saving' | 'error';

let token: string | null = null;
let phase: Phase | null = null; // null: editor not mounted
let plugins: EditorPlugin[] = [];
let base: string | null = null; // commit the page and the loaded sources come from
let banner: HTMLElement | null = null;
let modal: HTMLElement | null = null;

// ─── Entry points ───────────────────────────────────────────────────────────

/** The keyboard shortcut. */
export function launch() {
  if (phase || modal) return;
  const saved = sessionStorage.getItem(TOKEN_KEY);
  if (saved) start(saved);
  else showUnlock();
}

/** Reopens the editor after a reload the editor itself asked for. */
export function resume() {
  const attempts = Number(sessionStorage.getItem(RESUME_KEY) ?? 0);
  sessionStorage.removeItem(RESUME_KEY);
  // Drop the cache-busting ?admin=… parameter from the address bar.
  const url = new URL(location.href);
  if (url.searchParams.has('admin')) {
    url.searchParams.delete('admin');
    history.replaceState(history.state, '', url);
  }
  const saved = sessionStorage.getItem(TOKEN_KEY);
  if (saved && !phase) start(saved, attempts);
}

// ─── Password prompt ────────────────────────────────────────────────────────

function showUnlock() {
  modal = document.createElement('div');
  modal.className = 'fixed inset-0 z-[60] flex items-center justify-center bg-black/40 px-6';
  modal.innerHTML = `
    <form class="w-full max-w-sm rounded-md border-2 border-orange-300 bg-paper p-6 shadow-xl">
      <h2 class="mb-4 text-lg font-semibold">admin editor</h2>
      ${credentials.configured
        ? `<input name="password" type="password" autocomplete="current-password" placeholder="password"
             class="w-full rounded-sm border border-gray-300 bg-white px-2 py-1.5 outline-none focus:border-orange-400" />
           <p data-error class="mt-2 min-h-5 text-sm text-red-600"></p>
           <div class="mt-3 flex justify-end gap-2">
             <button type="button" data-cancel class="rounded-sm px-3 py-1 text-sm text-gray-600 hover:bg-gray-200">cancel</button>
             <button type="submit" class="rounded-sm bg-orange-500 px-3 py-1 text-sm font-medium text-white hover:bg-orange-600 disabled:opacity-50">unlock</button>
           </div>`
        : `<p class="text-sm text-gray-700">Not set up yet. Run <code class="rounded-sm bg-gray-200 px-1">npm run admin:setup</code>,
             commit <code class="rounded-sm bg-gray-200 px-1">src/admin/credentials.json</code>, and deploy.</p>
           <div class="mt-4 flex justify-end">
             <button type="button" data-cancel class="rounded-sm px-3 py-1 text-sm text-gray-600 hover:bg-gray-200">close</button>
           </div>`}
    </form>`;
  document.body.append(modal);

  const form = modal.querySelector('form')!;
  const input = form.querySelector<HTMLInputElement>('input');
  const error = form.querySelector<HTMLElement>('[data-error]');
  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]');
  const close = () => { modal?.remove(); modal = null; };

  modal.addEventListener('mousedown', (e) => { if (e.target === modal) close(); });
  modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  form.querySelector('[data-cancel]')!.addEventListener('click', close);
  input?.focus();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!input || !error || !submit || !credentials.configured) return;
    submit.disabled = true;
    submit.textContent = 'unlocking…';
    error.textContent = '';
    try {
      const secret = await decryptSecret(credentials, input.value);
      sessionStorage.setItem(TOKEN_KEY, secret);
      close();
      start(secret);
    } catch {
      error.textContent = 'Wrong password.';
      input.select();
      submit.disabled = false;
      submit.textContent = 'unlock';
    }
  });
}

// ─── Lifecycle ──────────────────────────────────────────────────────────────

async function start(secret: string, reloads = 0) {
  token = secret;
  mount();
  try {
    if (DEV) {
      base = await headSha(token);
    } else {
      await waitUntilCurrent(undefined, reloads);
      base = __BUILD_SHA__;
    }
    await loadPlugins();
    // After the plugins' listeners, so it sees clicks they've already handled.
    document.addEventListener('click', onClick, true);
    setPhase('editing');
  } catch (err) {
    fail(err);
  }
}

async function loadPlugins() {
  if (!plugins.length) {
    if (document.querySelector('[data-edit]')) plugins.push(createFieldsPlugin());
    if (document.querySelector('[data-work-editor]')) plugins.push(createWorkPlugin());
    if (document.querySelector('[data-cv-editor]')) plugins.push(createCvPlugin());
    if (document.querySelector('[data-notes-list]')) plugins.push(createNoteListPlugin());
    if (document.querySelector('[data-note]')) plugins.push(createNotePlugin());
  }
  const ctx: EditorContext = {
    token: token!,
    base: base!,
    canEdit: () => phase === 'editing',
    changed: () => { if (phase === 'editing') setPhase('editing'); },
  };
  for (const p of plugins) await p.load(ctx);
}

function mount() {
  document.documentElement.classList.add('admin-mode');
  banner = document.createElement('div');
  banner.id = 'admin-banner';
  banner.className = 'fixed inset-x-0 top-0 z-50 flex h-10 items-center gap-3 px-4 text-sm text-white shadow-md transition-colors';
  banner.innerHTML = `
    <span class="shrink-0 font-semibold tracking-wide">✎ ADMIN EDITOR MODE</span>
    <span data-status class="min-w-0 truncate opacity-90"></span>
    <span class="ml-auto flex shrink-0 gap-2">
      <button data-action="save" class="rounded-sm bg-white px-2.5 py-0.5 font-medium text-orange-600 hover:bg-orange-100 disabled:opacity-50 disabled:hover:bg-white">save</button>
      <button data-action="discard" class="rounded-sm px-2.5 py-0.5 hover:bg-white/20 disabled:opacity-50 disabled:hover:bg-transparent">discard</button>
      <button data-action="exit" class="rounded-sm px-2.5 py-0.5 hover:bg-white/20">exit</button>
    </span>`;
  banner.querySelector('[data-action=save]')!.addEventListener('click', save);
  banner.querySelector('[data-action=discard]')!.addEventListener('click', discard);
  banner.querySelector('[data-action=exit]')!.addEventListener('click', exit);
  document.body.append(banner);

  document.addEventListener('keydown', onKeydown, true);
  window.addEventListener('beforeunload', onBeforeUnload);
  document.addEventListener('astro:after-swap', onNavigated);
}

/** Moved to another page of the site (Astro client-side navigation): stay in edit mode there. */
function onNavigated() {
  if (phase === 'editing') sessionStorage.setItem(RESUME_KEY, '0');
  teardown();
}

/** Leaves edit mode and forgets the token (the next shortcut asks for the password). */
function exit() {
  if (changeCount() && !confirm('Discard unsaved edits and exit?')) return;
  sessionStorage.removeItem(TOKEN_KEY);
  teardown();
}

function teardown() {
  for (const p of plugins) p.teardown();
  plugins = [];
  base = null;
  phase = null;
  token = null;
  banner?.remove();
  banner = null;
  document.documentElement.classList.remove('admin-mode', 'admin-locked');
  document.removeEventListener('click', onClick, true);
  document.removeEventListener('keydown', onKeydown, true);
  window.removeEventListener('beforeunload', onBeforeUnload);
  document.removeEventListener('astro:after-swap', onNavigated);
}

function fail(err: unknown) {
  if (err instanceof GitHubError && err.status === 401) {
    sessionStorage.removeItem(TOKEN_KEY);
    setPhase('error', 'GitHub rejected the token (expired or revoked?). Make a new one and re-run npm run admin:setup.');
  } else {
    setPhase('error', err instanceof Error ? err.message : String(err));
  }
}

// ─── Staying in sync with the live site ─────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (sha: string) => sha.slice(0, 7);

async function liveSha(): Promise<string | null> {
  try {
    const res = await fetch(`/build.json?t=${Date.now()}`, { cache: 'no-store' });
    return (await res.json()).sha;
  } catch {
    return null;
  }
}

/**
 * Resolves once this page is the build of the newest commit. If a newer build
 * is already live, reloads onto it; if one is still deploying, waits for it.
 * `saved` is a commit we just made, in case GitHub's API hasn't caught up yet.
 * `target` is where to reload to, if not this page (e.g. a renamed note).
 */
async function waitUntilCurrent(saved?: string, reloads = 0, target?: string): Promise<void> {
  const started = Date.now();
  setPhase(saved ? 'waiting' : 'checking', saved ? `saved ${short(saved)} · waiting for deploy…` : 'checking the site is up to date…');
  for (;;) {
    let want = await headSha(token!);
    if (saved && want === __BUILD_SHA__) want = saved;
    if (want === __BUILD_SHA__) return;

    if ((await liveSha()) === want) {
      if (reloads >= MAX_RELOADS) {
        throw new Error(`The site is live at ${short(want)} but this tab keeps loading an older copy. Hard-refresh and try again.`);
      }
      sessionStorage.setItem(RESUME_KEY, String(reloads + 1));
      // A new URL so neither the browser nor the CDN can hand back the old page.
      const url = new URL(target ?? location.href, location.origin);
      url.searchParams.set('admin', short(want));
      location.replace(url);
      return new Promise(() => {}); // the page is going away
    }

    const secs = Math.round((Date.now() - started) / 1000);
    const failed = await deployFailed(token!, want);
    setPhase('waiting', failed
      ? `deploy of ${short(want)} failed. Fix or re-run it on GitHub Actions; editing unlocks once it's live.`
      : `${saved ? 'saved' : 'site is behind the repo:'} ${short(want)} is deploying (${secs}s)… editing unlocks once it's live.`);
    await sleep(POLL_MS);
  }
}

// ─── Saving ─────────────────────────────────────────────────────────────────

const changeCount = () => plugins.reduce((n, p) => n + p.changeCount(), 0);
const problem = () => plugins.map((p) => p.problem()).find((x) => x) ?? null;

async function save() {
  if (phase !== 'editing') return;
  for (const p of plugins) p.finishPending();
  if (!changeCount()) return;
  const blocked = problem();
  if (blocked) {
    setPhase('editing', blocked);
    return;
  }

  setPhase('saving', 'committing…');
  let commit: string;
  let redirect: string | undefined;
  try {
    const parts = await Promise.all(plugins.map((p) => p.changes()));
    redirect = parts.map((c) => c.redirect).find(Boolean);
    const files = parts.flatMap((c) => c.files);
    const summary = parts.flatMap((c) => c.summary).join('; ');
    commit = await commitFiles(token!, base!, files, `Admin edit: ${summary}\n\nCommitted from the site's admin editor.`);
  } catch (err) {
    if (err instanceof GitHubError && (err.status === 409 || err.status === 422)) {
      setPhase('editing', 'The repo changed on GitHub since you opened the editor. Copy your edits somewhere, then exit and reload.');
    } else if (err instanceof GitHubError && err.status === 401) {
      fail(err);
    } else {
      setPhase('editing', `save failed: ${err instanceof Error ? err.message : err}`);
    }
    return;
  }

  for (const p of plugins) p.markSaved();

  if (DEV && redirect) {
    sessionStorage.setItem(RESUME_KEY, '0');
    location.assign(redirect);
    return;
  }
  if (DEV) {
    base = commit;
    await loadPlugins();
    setPhase('editing', `committed ${short(commit)} (dev server: not waiting for the deploy)`);
    return;
  }
  try {
    await waitUntilCurrent(commit, 0, redirect);
  } catch (err) {
    fail(err);
  }
}

function discard() {
  if (phase !== 'editing') return;
  for (const p of plugins) p.finishPending();
  if (!changeCount() || !confirm('Discard all unsaved edits?')) return;
  for (const p of plugins) p.discard();
  setPhase('editing');
}

function onClick(e: MouseEvent) {
  // Plugins handle (and preventDefault) clicks on what they edit; this only
  // guards leaving the page with unsaved edits.
  if (e.defaultPrevented || !changeCount()) return;
  if (e.target instanceof Element && e.target.closest('a[href]')
      && !confirm('You have unsaved edits. Leave anyway?')) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function onKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    save();
  }
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (changeCount()) e.preventDefault();
}

// ─── Banner ─────────────────────────────────────────────────────────────────

const PHASE_COLORS: Record<Phase, string> = {
  checking: 'bg-gray-600',
  waiting: 'bg-gray-600',
  saving: 'bg-gray-600',
  editing: 'bg-orange-500',
  error: 'bg-red-600',
};

function setPhase(next: Phase, status?: string) {
  phase = next;
  if (!banner) return;
  banner.classList.remove(...Object.values(PHASE_COLORS));
  banner.classList.add(PHASE_COLORS[next]);
  document.documentElement.classList.toggle('admin-locked', next !== 'editing');

  const changed = phase === 'editing' ? changeCount() : 0;
  const statusEl = banner.querySelector<HTMLElement>('[data-status]')!;
  if (status === undefined && next === 'editing') {
    status = changed
      ? `${changed} unsaved change${changed === 1 ? '' : 's'} · ⌘/Ctrl+S to save`
      : 'click anything outlined to edit it';
    const blocked = problem();
    if (blocked) status = blocked;
  }
  statusEl.textContent = status ?? '';
  statusEl.title = status ?? '';
  if (next === 'waiting') {
    statusEl.innerHTML = `${escapeHtml(status ?? '')} <a href="${ACTIONS_URL}" target="_blank" rel="noopener" class="underline">actions ↗</a>`;
  }

  banner.querySelector<HTMLButtonElement>('[data-action=save]')!.disabled = next !== 'editing' || !changed;
  banner.querySelector<HTMLButtonElement>('[data-action=discard]')!.disabled = next !== 'editing' || !changed;
}
