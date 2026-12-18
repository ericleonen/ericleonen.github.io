// Admin editor: lets the site owner edit page text in place and commit the
// result straight to GitHub, which redeploys the site.
//
// A page opts in by marking elements with data-edit="<frontmatter key path>"
// (or "body" for the markdown body), inside an ancestor with
// data-edit-file="<repo path of the .md file>". data-edit-kind="markdown" makes
// a field multi-line markdown; the default is a single line of plain text.
//
// Loaded on demand (see AdminShortcut.astro), so visitors never download it.
//
// Two rules keep the page, the repo and the live site from drifting apart:
//   1. Editing is only allowed when this page was built from the newest commit
//      on the deploy branch. Otherwise the editor waits for the deploy to finish
//      and reloads onto the fresh build.
//   2. After a save, the editor locks until that commit is live, then reloads.
// So there is never more than one pending edit, and you always edit what's live.
import { parseDocument } from 'yaml';
import { marked } from 'marked';
import credentials from './credentials.json';
import { decryptSecret } from './crypto.js';
import { REPO } from './config';
import { GitHubError, commitFiles, deployFailed, headSha, readFile } from './github';
import { RESUME_KEY, TOKEN_KEY } from './session';

const POLL_MS = 8000;
const MAX_RELOADS = 3;
const DEV = import.meta.env.DEV;
const ACTIONS_URL = `https://github.com/${REPO.owner}/${REPO.name}/actions`;

type Kind = 'text' | 'markdown';
type Phase = 'checking' | 'waiting' | 'editing' | 'saving' | 'error';

interface Field {
  el: HTMLElement;
  file: string; // repo path of the .md file it lives in
  key: string;
  path: Array<string | number>;
  kind: Kind;
  original: string;
  value: string;
  before: string | null; // value when the current edit began; null when not editing
}

interface Source {
  frontmatter: string; // YAML between the --- fences, with trailing newline
  body: string;        // everything after the closing fence
}

let token: string | null = null;
let phase: Phase | null = null; // null: editor not mounted
let fields: Field[] = [];
let sources = new Map<string, Source>();
let base: string | null = null; // commit the loaded sources (and this page) come from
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
    await loadSources();
    setPhase('editing');
  } catch (err) {
    fail(err);
  }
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

  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeydown, true);
  window.addEventListener('beforeunload', onBeforeUnload);
  document.addEventListener('astro:after-swap', teardown);
}

/** Leaves edit mode and forgets the token (the next shortcut asks for the password). */
function exit() {
  if (isDirty() && !confirm('Discard unsaved edits and exit?')) return;
  sessionStorage.removeItem(TOKEN_KEY);
  teardown();
}

function teardown() {
  for (const f of fields) {
    f.value = f.original;
    stopEditing(f);
    render(f);
  }
  fields = [];
  sources = new Map();
  base = null;
  phase = null;
  token = null;
  banner?.remove();
  banner = null;
  document.documentElement.classList.remove('admin-mode', 'admin-locked');
  document.removeEventListener('click', onClick, true);
  document.removeEventListener('keydown', onKeydown, true);
  window.removeEventListener('beforeunload', onBeforeUnload);
  document.removeEventListener('astro:after-swap', teardown);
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
 */
async function waitUntilCurrent(saved?: string, reloads = 0): Promise<void> {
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
      const url = new URL(location.href);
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

// ─── Reading and writing the .md files ──────────────────────────────────────

const FRONTMATTER = /^---\r?\n([\s\S]*?\r?\n)---(?:\r?\n|$)/;
const tidyMarkdown = (text: string) => text.trim();

/** Reads every file the page's fields come from, as of `base`, and binds the fields. */
async function loadSources() {
  const els = [...document.querySelectorAll<HTMLElement>('[data-edit]')];
  const fileOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-edit-file]')?.dataset.editFile;
  const files = [...new Set(els.map(fileOf).filter((f): f is string => !!f))];

  sources = new Map(await Promise.all(files.map(async (file) => {
    const text = await readFile(token!, file, base!);
    const match = text.match(FRONTMATTER);
    if (!match) throw new Error(`${file} has no frontmatter.`);
    return [file, { frontmatter: match[1], body: text.slice(match[0].length) }] as const;
  })));
  const docs = new Map([...sources].map(([file, src]) => [file, parseDocument(src.frontmatter)]));

  fields = [];
  for (const el of els) {
    const file = fileOf(el);
    const key = el.dataset.edit!;
    const kind = (el.dataset.editKind ?? 'text') as Kind;
    const path = key.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p));
    let value = !file ? undefined : key === 'body' ? sources.get(file)!.body : docs.get(file)!.getIn(path);
    if (!file || typeof value !== 'string') {
      console.warn(`[admin] ${key} (${file ?? 'no data-edit-file'}) is not editable text; leaving it read-only.`);
      continue;
    }
    if (kind === 'markdown') value = tidyMarkdown(value);
    fields.push({ el, file, key, path, kind, original: value, value, before: null });
  }
}

/** The new text of `file` with `changed` (its fields) applied. */
function buildFile(file: string, changed: Field[]): string {
  const src = sources.get(file)!;
  let frontmatter = src.frontmatter;
  const yamlChanges = changed.filter((f) => f.key !== 'body');
  if (yamlChanges.length) {
    // parseDocument + setIn keeps comments, quoting and layout intact.
    const doc = parseDocument(src.frontmatter);
    for (const f of yamlChanges) doc.setIn(f.path, f.kind === 'markdown' ? f.value + '\n' : f.value);
    frontmatter = doc.toString({ lineWidth: 0 });
  }
  const bodyField = changed.find((f) => f.key === 'body');
  const body = bodyField
    ? src.body.match(/^\s*/)![0] + bodyField.value + '\n'
    : src.body;
  return `---\n${frontmatter}---\n${body}`;
}

async function save() {
  if (phase !== 'editing') return;
  for (const f of fields) if (f.before !== null) finishEditing(f);
  const changed = fields.filter((f) => f.value !== f.original);
  if (!changed.length) return;

  const byFile = new Map<string, Field[]>();
  for (const f of changed) byFile.set(f.file, [...(byFile.get(f.file) ?? []), f]);
  const files = [...byFile].map(([path, fs]) => ({ path, text: buildFile(path, fs) }));
  const summary = [...byFile].map(([path, fs]) =>
    `${path.replace(/^src\/content\//, '')} (${fs.map((f) => f.key).join(', ')})`).join('; ');

  setPhase('saving', 'committing…');
  let commit: string;
  try {
    commit = await commitFiles(token!, base!, files, `Edit ${summary}\n\nCommitted from the site's admin editor.`);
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

  for (const f of fields) f.original = f.value;
  updateDirty();

  if (DEV) {
    base = commit;
    await loadSources();
    setPhase('editing', `committed ${short(commit)} (dev server: not waiting for the deploy)`);
    return;
  }
  try {
    await waitUntilCurrent(commit);
  } catch (err) {
    fail(err);
  }
}

function discard() {
  if (phase !== 'editing' || !isDirty()) return;
  if (!confirm('Discard all unsaved edits?')) return;
  for (const f of fields) {
    stopEditing(f);
    f.value = f.original;
    render(f);
  }
  updateDirty();
  setPhase('editing');
}

// ─── In-place editing ───────────────────────────────────────────────────────

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Shows a field's value formatted the way the built site would show it. */
function render(f: Field) {
  if (f.kind === 'markdown') f.el.innerHTML = marked.parse(f.value, { async: false });
  else f.el.textContent = f.value;
}

function startEditing(f: Field) {
  if (phase !== 'editing' || f.before !== null) return;
  f.before = f.value;
  f.el.textContent = f.value; // raw markdown
  f.el.contentEditable = 'plaintext-only';
  if (f.el.contentEditable !== 'plaintext-only') f.el.contentEditable = 'true'; // older browsers
  f.el.classList.add('admin-editing');
  f.el.addEventListener('blur', onFieldBlur);
  f.el.focus();
  const sel = getSelection();
  sel?.selectAllChildren(f.el);
  sel?.collapseToEnd();
}

/** Ends an edit, keeping the typed text (or the previous text if `cancel`). */
function finishEditing(f: Field, cancel = false) {
  if (f.before === null) return;
  if (cancel) {
    f.value = f.before;
  } else {
    const typed = f.el.innerText.replace(/\u00a0/g, ' ');
    f.value = f.kind === 'markdown' ? tidyMarkdown(typed) : typed.replace(/\s+/g, ' ').trim();
  }
  stopEditing(f);
  render(f);
  updateDirty();
}

function stopEditing(f: Field) {
  f.before = null;
  f.el.removeEventListener('blur', onFieldBlur);
  f.el.removeAttribute('contenteditable');
  f.el.classList.remove('admin-editing');
}

const fieldOf = (target: EventTarget | null) =>
  target instanceof Element ? fields.find((f) => f.el === target.closest('[data-edit]')) : undefined;

function onFieldBlur(e: FocusEvent) {
  const f = fieldOf(e.currentTarget);
  if (f) finishEditing(f);
}

function onClick(e: MouseEvent) {
  const f = fieldOf(e.target);
  if (f) {
    e.preventDefault(); // don't follow links inside editable text
    startEditing(f);
  } else if (isDirty() && e.target instanceof Element && e.target.closest('a[href]')
      && !confirm('You have unsaved edits. Leave anyway?')) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function onKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    save();
    return;
  }
  const f = fieldOf(e.target);
  if (!f || f.before === null) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    finishEditing(f, true);
  } else if (e.key === 'Enter' && f.kind !== 'markdown') {
    e.preventDefault(); // single-line fields
    f.el.blur();
  }
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (isDirty()) e.preventDefault();
}

// ─── Banner ─────────────────────────────────────────────────────────────────

const isDirty = () => fields.some((f) => f.value !== f.original || (f.before !== null && f.el.innerText !== f.before));

function updateDirty() {
  for (const f of fields) f.el.classList.toggle('admin-dirty', f.value !== f.original);
  if (phase === 'editing') setPhase('editing');
}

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

  const changed = fields.filter((f) => f.value !== f.original).length;
  const statusEl = banner.querySelector<HTMLElement>('[data-status]')!;
  if (status === undefined && next === 'editing') {
    status = changed
      ? `${changed} unsaved change${changed === 1 ? '' : 's'} · ⌘/Ctrl+S to save`
      : 'click any outlined text to edit its markdown';
  }
  statusEl.textContent = status ?? '';
  statusEl.title = status ?? '';
  if (next === 'waiting') {
    statusEl.innerHTML = `${escapeHtml(status ?? '')} <a href="${ACTIONS_URL}" target="_blank" rel="noopener" class="underline">actions ↗</a>`;
  }

  banner.querySelector<HTMLButtonElement>('[data-action=save]')!.disabled = next !== 'editing' || !changed;
  banner.querySelector<HTMLButtonElement>('[data-action=discard]')!.disabled = next !== 'editing' || !changed;
}
