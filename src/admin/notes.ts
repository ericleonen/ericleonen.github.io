// eric's notes editing (the format is described in src/lib/notes.ts).
//
// On /notes: "+ add note" starts a new note (its whole file, from a template,
// plus the URL slug, filled in from the title until you change it), and each
// note has delete / restore. Saving a single new note takes you to its page.
//
// On /notes/<slug>: click the note to edit its whole file, previewed exactly
// as it will appear (the quiz stays playable: clicks on it don't open the
// editor). The slug can be changed above the note; saving then moves the file
// and takes you to the new URL.
import { parseDocument } from 'yaml';
import { noteHtml, noteListItemHtml, parseNoteBody, type NoteData, type QuizQuestion } from '../lib/notes';
import { mountQuiz } from '../lib/quiz';
import { escapeHtml } from '../lib/workCard';
import { FRONTMATTER } from './fields';
import { listDir, readFile, type FileChange } from './github';
import { slugify } from './work';
import type { EditorContext, EditorPlugin } from './types';

const DIR = 'src/content/notes';
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pathOf = (slug: string) => `${DIR}/${slug}.md`;
const localToday = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD

const template = () => `---
title: "Title of the Paper"
authors: "Last & Last (2024)"
citation: >-
  Last, F. M., & Last, F. M. (2024). Title of the paper. *Journal Name*,
  *12*(3), 45–67. https://doi.org/10.0000/xxxx
read: ${localToday()}
---

Your summary, in markdown: the question the paper asks, how it answers it,
what it finds, and why it matters.

## Quiz

### What question is the paper trying to answer?
- [ ] A wrong answer
- [x] The right answer
- [ ] Another wrong answer

> Optional: why the right answer is right. Shown after answering.
`;

type Parsed = { data: NoteData; body: { summary: string; quiz: QuizQuestion[] } };

/** Checks a whole note file (frontmatter like content.config.ts, then the quiz). */
function parseNote(text: string): { note: Parsed } | { error: string } {
  const m = text.match(FRONTMATTER);
  if (!m) return { error: 'Start with frontmatter: a "---" line, title/authors/citation/read, then another "---".' };
  const doc = parseDocument(m[1], { customTags: ['timestamp'] });
  if (doc.errors.length) return { error: `YAML: ${doc.errors[0].message.split('\n')[0]}` };
  const d = doc.toJS() ?? {};
  for (const f of ['title', 'authors', 'citation']) {
    if (typeof d[f] !== 'string' || !d[f].trim()) return { error: `${f}: needs some text.` };
  }
  const rawDate = String((doc.get('read', true) as { source?: string } | undefined)?.source ?? '');
  if (!(d.read instanceof Date) || isNaN(d.read.valueOf()) || !d.read.toISOString().startsWith(rawDate)) {
    return { error: 'read: must be a real date like 2026-12-20, without quotes.' };
  }
  const body = parseNoteBody(text.slice(m[0].length));
  if ('error' in body) return { error: body.error };
  return { note: { data: { title: d.title, authors: d.authors, citation: d.citation, read: d.read }, body } };
}

/** Slugs of the notes in the repo as of `base`. */
async function existingSlugs(ctx: EditorContext) {
  return new Set((await listDir(ctx.token, DIR, ctx.base))
    .filter((n) => n.endsWith('.md') && !n.startsWith('_')).map((n) => n.slice(0, -3)));
}

const slugProblem = (slug: string, taken: Set<string>) =>
  !SLUG.test(slug) ? 'URL: lowercase letters, numbers and single dashes only.'
  : taken.has(slug) ? `URL: /notes/${slug} is already taken.`
  : null;

const slugInput = (slug: string) =>
  `<label class="flex min-w-0 items-center gap-1 text-xs text-gray-500">/notes/<input data-note-slug-input value="${escapeHtml(slug)}" spellcheck="false"
    class="min-w-0 flex-1 rounded-sm border border-gray-300 bg-white px-1.5 py-0.5 font-mono text-xs text-gray-800 outline-none focus:border-blue-500" /></label>`;

function fitTextarea(ta: HTMLTextAreaElement) {
  const fit = () => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`; };
  ta.addEventListener('input', fit);
  requestAnimationFrame(fit);
}

// ─── A note's own page ──────────────────────────────────────────────────────

export function createNotePlugin(): EditorPlugin {
  let ctx: EditorContext;
  let el: HTMLElement;
  let slug = '';          // slug at load (the file's name)
  let newSlug = '';
  let taken = new Set<string>();
  let original = '';
  let text = '';
  let parsed: Parsed;
  let error: string | null = null;
  let before: string | null = null; // text when the open edit began

  const slugError = () => (newSlug === slug ? null : slugProblem(newSlug, taken));
  const changed = () => text !== original || newSlug !== slug;

  async function load(context: EditorContext) {
    ctx = context;
    if (!el) {
      el = document.querySelector<HTMLElement>('[data-note]')!;
      slug = newSlug = el.dataset.noteSlug!;
      el.classList.add('admin-entry');
      el.addEventListener('click', onClick, true);
      el.addEventListener('input', onInput, true);
      el.addEventListener('keydown', onKeydown, true);
    }
    original = text = await readFile(ctx.token, pathOf(slug), ctx.base);
    taken = await existingSlugs(ctx);
    const result = parseNote(text);
    if ('error' in result) throw new Error(`${pathOf(slug)}: ${result.error}`);
    parsed = result.note;
    render();
  }

  function render() {
    const editing = before !== null;
    const slugErr = slugError();
    const bar = `<div class="admin-entry-bar mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
        ${slugInput(newSlug)}
        <span data-slug-error class="text-xs text-red-600">${escapeHtml(slugErr ?? '')}</span>
      </div>`;
    let content: string;
    if (editing) {
      content = `<textarea class="admin-raw" spellcheck="true">${escapeHtml(text)}</textarea>
        <p class="admin-raw-error mt-1 text-xs text-red-600">${escapeHtml(error ?? '')}</p>`;
    } else if (error) {
      content = `<pre class="admin-raw-invalid">${escapeHtml(text)}</pre>
        <p class="admin-raw-error mt-1 text-xs text-red-600">${escapeHtml(error)} Click to fix.</p>`;
    } else {
      content = noteHtml(parsed.data, parsed.body);
    }
    el.innerHTML = bar + content;
    el.classList.toggle('admin-dirty', changed());
    el.classList.toggle('admin-invalid', !!error);
    el.classList.toggle('admin-editing', editing);
    el.querySelectorAll<HTMLElement>('[data-quiz]').forEach(mountQuiz);
    if (editing) {
      const ta = el.querySelector('textarea')!;
      fitTextarea(ta);
      ta.addEventListener('blur', () => finishEditing());
    }
  }

  function startEditing() {
    if (!ctx.canEdit() || before !== null) return;
    before = text;
    render();
    const ta = el.querySelector('textarea')!;
    ta.focus();
    ta.setSelectionRange(0, 0);
  }

  function finishEditing(cancel = false) {
    if (before === null) return;
    text = cancel ? before : (el.querySelector('textarea')?.value ?? text);
    before = null;
    const result = parseNote(text);
    if ('error' in result) error = result.error;
    else { error = null; parsed = result.note; }
    render();
    ctx.changed();
  }

  function onClick(e: MouseEvent) {
    const target = e.target as Element;
    // The slug box, the open textarea, and the quiz (playable in the preview) aren't edit triggers.
    if (target.closest('.admin-entry-bar, textarea, [data-quiz]')) return;
    if (target.closest('a[href]')) e.preventDefault();
    startEditing();
  }

  function onInput(e: Event) {
    const input = e.target as HTMLInputElement;
    if (!input.matches('[data-note-slug-input]')) return;
    newSlug = input.value.trim();
    el.querySelector('[data-slug-error]')!.textContent = slugError() ?? '';
    el.classList.toggle('admin-dirty', changed());
    ctx.changed();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && before !== null) {
      e.preventDefault();
      finishEditing(true);
    }
  }

  function restorePlain() {
    el.classList.remove('admin-entry', 'admin-dirty', 'admin-invalid', 'admin-editing');
    el.innerHTML = noteHtml(parsed.data, parsed.body);
    el.querySelectorAll<HTMLElement>('[data-quiz]').forEach(mountQuiz);
  }

  return {
    load,
    finishPending: () => finishEditing(),
    changeCount: () => (changed() ? 1 : 0),
    problem: () => (error ? `Fix the note before saving: ${error}` : slugError()),
    async changes() {
      if (!changed()) return { files: [], summary: [] };
      if (newSlug === slug) return { files: [{ path: pathOf(slug), text }], summary: [`note ${slug}`] };
      const files: FileChange[] = [{ path: pathOf(slug), delete: true }, { path: pathOf(newSlug), text }];
      return { files, summary: [`note ${slug} → ${newSlug}`], redirect: `/notes/${newSlug}` };
    },
    markSaved() {
      original = text;
      slug = newSlug;
      render();
      ctx.changed();
    },
    discard() {
      before = null;
      text = original;
      newSlug = slug;
      error = null;
      const result = parseNote(text);
      if ('note' in result) parsed = result.note;
      render();
      ctx.changed();
    },
    teardown() {
      before = null;
      text = original;
      const result = parseNote(text);
      if ('note' in result) parsed = result.note;
      restorePlain();
      el.removeEventListener('click', onClick, true);
      el.removeEventListener('input', onInput, true);
      el.removeEventListener('keydown', onKeydown, true);
    },
  };
}

// ─── The list on /notes ─────────────────────────────────────────────────────

interface ListItem {
  el: HTMLElement;
  slug: string;
  isNew: boolean;
  deleted: boolean;
  text: string;           // new notes only
  error: string | null;   // new notes only
  slugTouched: boolean;   // new notes: the slug was typed, so stop following the title
}

export function createNoteListPlugin(): EditorPlugin {
  let ctx: EditorContext;
  let list: HTMLElement;
  let addButton: HTMLButtonElement | null = null;
  let items: ListItem[] = [];
  let taken = new Set<string>();

  const newItems = () => items.filter((i) => i.isNew);
  const slugErrorOf = (it: ListItem) => {
    if (!it.isNew) return null;
    const others = new Set([...taken, ...newItems().filter((o) => o !== it).map((o) => o.slug)]);
    return slugProblem(it.slug, others);
  };

  async function load(context: EditorContext) {
    ctx = context;
    if (!list) {
      list = document.querySelector<HTMLElement>('[data-notes-list]')!;
      items = [...list.querySelectorAll<HTMLElement>('.note-item')].map((el) => ({
        el, slug: el.dataset.noteSlug!, isNew: false, deleted: false, text: '', error: null, slugTouched: false,
      }));
      addButton = document.createElement('button');
      addButton.type = 'button';
      addButton.className = 'admin-note-add mb-6 rounded-sm border border-dashed border-orange-400 px-3 py-1.5 text-sm text-orange-600 hover:bg-orange-50';
      addButton.textContent = '+ add note';
      addButton.addEventListener('click', add);
      list.before(addButton);
      list.addEventListener('pointerdown', onPointerDown, true);
      list.addEventListener('click', onClick, true);
      list.addEventListener('input', onInput, true);
    }
    taken = await existingSlugs(ctx);
    for (const it of items) render(it);
  }

  function render(it: ListItem) {
    it.el.classList.add('admin-entry');
    it.el.classList.toggle('admin-dirty', it.isNew || it.deleted);
    it.el.classList.toggle('admin-deleted', it.deleted);
    it.el.classList.toggle('admin-invalid', !!(it.error || slugErrorOf(it)));
    if (it.isNew) {
      it.el.innerHTML = `<div class="admin-entry-bar mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span class="text-xs font-medium text-orange-600">new note</span>
          ${slugInput(it.slug)}
          <button type="button" data-note-delete class="ml-auto rounded-sm px-2 py-0.5 text-xs text-red-600 hover:bg-red-50">remove</button>
        </div>
        <textarea class="admin-raw" spellcheck="true">${escapeHtml(it.text)}</textarea>
        <p class="admin-raw-error mt-1 text-xs text-red-600">${escapeHtml(it.error ?? slugErrorOf(it) ?? '')}</p>`;
      fitTextarea(it.el.querySelector('textarea')!);
    } else {
      const link = it.el.querySelector('a')?.outerHTML ?? '';
      it.el.innerHTML = `<div class="admin-entry-bar flex items-start gap-3">
          <div class="min-w-0 flex-1">${link}</div>
          <button type="button" data-note-delete class="shrink-0 rounded-sm px-2 py-0.5 text-xs ${it.deleted ? 'bg-gray-200 text-gray-700' : 'text-red-600 hover:bg-red-50'}">${it.deleted ? 'restore' : 'delete'}</button>
        </div>`;
    }
  }

  /** Re-checks a new note as it's typed: frontmatter, quiz, and the slug (from the title, unless typed). */
  function check(it: ListItem) {
    const ta = it.el.querySelector('textarea');
    if (ta) it.text = ta.value;
    const result = parseNote(it.text);
    it.error = 'error' in result ? result.error : null;
    if ('note' in result && !it.slugTouched) {
      it.slug = slugify(result.note.data.title);
      const input = it.el.querySelector<HTMLInputElement>('[data-note-slug-input]');
      if (input) input.value = it.slug;
    }
    it.el.classList.toggle('admin-invalid', !!(it.error || slugErrorOf(it)));
    const errEl = it.el.querySelector('.admin-raw-error');
    if (errEl) errEl.textContent = it.error ?? slugErrorOf(it) ?? '';
    ctx.changed();
  }

  function add() {
    if (!ctx.canEdit()) return;
    const el = document.createElement('div');
    el.className = 'note-item';
    const it: ListItem = { el, slug: '', isNew: true, deleted: false, text: template(), error: null, slugTouched: false };
    items.unshift(it);
    list.prepend(el);
    render(it);
    check(it);
    const ta = el.querySelector('textarea')!;
    ta.focus();
    ta.setSelectionRange(0, 0);
  }

  function itemOf(target: Element) {
    const el = target.closest<HTMLElement>('.note-item');
    return items.find((i) => i.el === el);
  }

  function onPointerDown(e: PointerEvent) {
    const btn = (e.target as Element).closest<HTMLElement>('[data-note-delete]');
    if (!btn || e.button !== 0 || !ctx.canEdit()) return;
    e.preventDefault();
    const it = itemOf(btn)!;
    if (it.isNew) {
      it.el.remove();
      items = items.filter((o) => o !== it);
    } else {
      it.deleted = !it.deleted;
      render(it);
    }
    ctx.changed();
  }

  function onClick(e: MouseEvent) {
    const target = e.target as Element;
    if (target.closest('[data-note-delete]')) e.preventDefault(); // handled on pointerdown
    else if (target.closest('a[href]') && itemOf(target)?.deleted) e.preventDefault();
  }

  function onInput(e: Event) {
    const target = e.target as HTMLElement;
    const it = itemOf(target);
    if (!it?.isNew) return;
    if (target.matches('[data-note-slug-input]')) {
      it.slug = (target as HTMLInputElement).value.trim();
      it.slugTouched = true;
    }
    check(it);
  }

  function reset() {
    for (const it of newItems()) it.el.remove();
    items = items.filter((i) => !i.isNew);
    for (const it of items) it.deleted = false;
  }

  return {
    load,
    finishPending: () => newItems().forEach(check),
    changeCount: () => items.filter((i) => i.isNew || i.deleted).length,
    problem() {
      const bad = newItems().find((i) => i.error || slugErrorOf(i));
      return bad ? `Fix the new note before saving: ${bad.error ?? slugErrorOf(bad)}` : null;
    },
    async changes() {
      const files: FileChange[] = [];
      const summary: string[] = [];
      for (const it of items) {
        if (it.deleted) { files.push({ path: pathOf(it.slug), delete: true }); summary.push(`delete note ${it.slug}`); }
        if (it.isNew) { files.push({ path: pathOf(it.slug), text: it.text }); summary.push(`new note ${it.slug}`); }
      }
      const added = newItems();
      return { files, summary, redirect: added.length === 1 ? `/notes/${added[0].slug}` : undefined };
    },
    markSaved() {
      for (const it of items.filter((i) => i.deleted)) it.el.remove();
      items = items.filter((i) => !i.deleted);
      for (const it of newItems()) {
        it.isNew = false;
        it.el.dataset.noteSlug = it.slug;
        const parsed = parseNote(it.text);
        if ('note' in parsed) it.el.innerHTML = noteListItemHtml(it.slug, parsed.note.data);
        render(it);
      }
      ctx.changed();
    },
    discard() {
      reset();
      for (const it of items) render(it);
      ctx.changed();
    },
    teardown() {
      reset();
      for (const it of items) {
        const link = it.el.querySelector('a')?.outerHTML ?? '';
        it.el.classList.remove('admin-entry', 'admin-dirty', 'admin-deleted', 'admin-invalid');
        it.el.innerHTML = link;
      }
      addButton?.remove();
      list.removeEventListener('pointerdown', onPointerDown, true);
      list.removeEventListener('click', onClick, true);
      list.removeEventListener('input', onInput, true);
    },
  };
}
