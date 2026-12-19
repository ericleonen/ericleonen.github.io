// CV page editing. The CV lives in src/content/cv.json; in edit mode each
// part (the contact line, interests, skills, and every entry in education,
// research, awards and teaching) is edited as a small block of YAML, checked
// as you go (lib/cv.ts) and shown exactly as the page will show it. Entries can
// be added between others, moved up or down, and deleted. Saving rewrites
// cv.json.
import { Document, parse, visit, isScalar } from 'yaml';
import { CV_BLOCKS, CV_LISTS, checkCvPart, formatCvJson, type CvData } from '../lib/cv';
import { escapeHtml } from '../lib/workCard';
import { readFile } from './github';
import type { EditorContext, EditorPlugin } from './types';

interface Entry {
  el: HTMLElement;
  key: string;            // "contact", "skills", … or a list name like "research"
  list: boolean;          // an entry in a list (can be added, moved, deleted)
  original: unknown;      // value at load; undefined for new entries
  value: unknown;         // last valid value (what's shown)
  text: string | null;    // YAML as typed, while it doesn't parse/check; else null
  error: string | null;
  deleted: boolean;
  before: string | null;  // YAML when the open edit began; null if not editing
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** YAML for editing: short lists of words on one line, sentences one per line. */
function toYaml(value: unknown): string {
  const doc = new Document(value);
  visit(doc, {
    Seq(_, node) {
      if (node.items.every((i) => isScalar(i) && String(i.value).length <= 40)) node.flow = true;
    },
  });
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

export function createCvPlugin(): EditorPlugin {
  let ctx: EditorContext;
  let root: HTMLElement;
  let file: string;
  let data: CvData = {};
  let entries: Entry[] = [];
  let originalOrder = new Map<string, Entry[]>();

  const listEl = (key: string) => root.querySelector<HTMLElement>(`[data-cv-list="${key}"]`)!;
  const listEntries = (key: string) => entries.filter((e) => e.list && e.key === key);
  const entryOf = (target: EventTarget | null) => {
    const el = target instanceof Element ? target.closest<HTMLElement>('.cv-entry') : null;
    return el ? entries.find((e) => e.el === el) : undefined;
  };
  const isNew = (e: Entry) => e.original === undefined;
  const isChanged = (e: Entry) => isNew(e) ? !e.deleted : e.deleted || !same(e.value, e.original);
  const orderChanged = (key: string) => {
    const now = listEntries(key).filter((e) => !isNew(e));
    const was = originalOrder.get(key) ?? [];
    return now.some((e, i) => e !== was[i]);
  };
  const renderValue = (e: Entry) => (e.list ? CV_LISTS : CV_BLOCKS)[e.key].render(e.value);

  // ── Loading ──

  async function load(context: EditorContext) {
    ctx = context;
    const first = !entries.length;
    if (first) {
      root = document.querySelector<HTMLElement>('[data-cv-editor]')!;
      file = root.dataset.cvFile!;
    }
    data = JSON.parse(await readFile(ctx.token, file, ctx.base));
    if (first) {
      for (const el of root.querySelectorAll<HTMLElement>('[data-cv-block]')) {
        const key = el.dataset.cvBlock!;
        entries.push(entry(el, key, false, data[key]));
      }
      for (const key of Object.keys(CV_LISTS)) {
        const values = (data[key] ?? []) as unknown[];
        [...listEl(key).querySelectorAll<HTMLElement>(':scope > .cv-entry')]
          .forEach((el, i) => entries.push(entry(el, key, true, values[i])));
      }
      root.addEventListener('pointerdown', onPointerDown, true);
      root.addEventListener('click', onClick, true);
      root.addEventListener('keydown', onKeydown, true);
    }
    rememberOrder();
    for (const e of entries) render(e);
    place();
  }

  function entry(el: HTMLElement, key: string, list: boolean, value: unknown): Entry {
    el.classList.add('admin-entry');
    return { el, key, list, original: value, value, text: null, error: null, deleted: false, before: null };
  }

  function rememberOrder() {
    originalOrder = new Map(Object.keys(CV_LISTS).map((k) => [k, listEntries(k)]));
  }

  // ── Rendering ──

  function render(e: Entry) {
    const editing = e.before !== null;
    const bar = e.list ? `<div class="admin-entry-bar mb-1 flex items-center justify-end gap-1 text-xs text-gray-500">
        <button type="button" data-cv-move="-1" title="move up" class="rounded-sm px-1.5 hover:bg-gray-200">↑</button>
        <button type="button" data-cv-move="1" title="move down" class="rounded-sm px-1.5 hover:bg-gray-200">↓</button>
        <button type="button" data-cv-delete class="rounded-sm px-2 py-0.5 ${e.deleted ? 'bg-gray-200 text-gray-700' : 'text-red-600 hover:bg-red-50'}">${e.deleted ? 'restore' : 'delete'}</button>
      </div>` : '';
    const yaml = e.text ?? toYaml(e.value);
    let content: string;
    if (editing) {
      content = `<textarea class="admin-raw" spellcheck="true">${escapeHtml(yaml)}</textarea>
        <p class="admin-raw-error mt-1 text-xs text-red-600">${escapeHtml(e.error ?? '')}</p>`;
    } else if (e.error) {
      content = `<pre class="admin-raw-invalid">${escapeHtml(yaml)}</pre>
        <p class="admin-raw-error mt-1 text-xs text-red-600">${escapeHtml(e.error)} Click to fix.</p>`;
    } else {
      content = renderValue(e);
    }
    e.el.innerHTML = bar + content;
    e.el.classList.toggle('admin-dirty', isChanged(e));
    e.el.classList.toggle('admin-deleted', e.deleted);
    e.el.classList.toggle('admin-invalid', !!e.error);
    e.el.classList.toggle('admin-editing', editing);
    if (editing) {
      const ta = e.el.querySelector('textarea')!;
      const fit = () => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`; };
      ta.addEventListener('input', fit);
      ta.addEventListener('blur', () => finishEditing(e));
      requestAnimationFrame(fit);
    }
  }

  /** Puts list entries in order, with "+ add" strips before, between and after them. */
  function place() {
    root.querySelectorAll('.admin-add-slot').forEach((s) => s.remove());
    for (const key of Object.keys(CV_LISTS)) {
      const list = listEl(key);
      listEntries(key).forEach((e, i) => {
        list.append(slot(key, i));
        list.append(e.el);
      });
      list.append(slot(key, listEntries(key).length));
    }
  }

  function slot(key: string, index: number) {
    const el = document.createElement('div');
    el.className = 'admin-add-slot';
    const noun = CV_LISTS[key].heading.replace(/ (experience|& awards)$/, '').replace(/s$/, '');
    el.innerHTML = `<button type="button" data-cv-add="${key}:${index}"><span>+ add ${escapeHtml(noun)}</span></button>`;
    return el;
  }

  // ── Editing ──

  function startEditing(e: Entry) {
    if (!ctx.canEdit() || e.before !== null || e.deleted) return;
    for (const other of entries) if (other !== e) finishEditing(other);
    e.before = e.text ?? toYaml(e.value);
    render(e);
    const ta = e.el.querySelector('textarea')!;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function finishEditing(e: Entry, cancel = false) {
    if (e.before === null) return;
    const typed = cancel ? e.before : (e.el.querySelector('textarea')?.value ?? e.before);
    e.before = null;
    let result: ReturnType<typeof checkCvPart>;
    try {
      // failsafe: every value is text as typed, so `gpa: 4.0` stays "4.0".
      result = checkCvPart(e.key, parse(typed, { schema: 'failsafe' }));
    } catch (err) {
      result = { error: `YAML: ${(err as Error).message.split('\n')[0]}` };
    }
    if ('error' in result) {
      e.text = typed;
      e.error = result.error;
    } else {
      e.text = null;
      e.error = null;
      e.value = result.value;
    }
    render(e);
    ctx.changed();
  }

  function add(key: string, index: number) {
    const el = document.createElement('div');
    el.className = 'cv-entry';
    const e = entry(el, key, true, undefined);
    e.value = structuredClone(CV_LISTS[key].template);
    const siblings = listEntries(key);
    const at = index < siblings.length ? entries.indexOf(siblings[index]) : entries.indexOf(siblings.at(-1)!) + 1;
    entries.splice(siblings.length ? at : entries.length, 0, e);
    place();
    startEditing(e);
    ctx.changed();
  }

  function move(e: Entry, by: number) {
    finishEditing(e);
    const siblings = listEntries(e.key);
    const other = siblings[siblings.indexOf(e) + by];
    if (!other) return;
    const a = entries.indexOf(e);
    const b = entries.indexOf(other);
    [entries[a], entries[b]] = [entries[b], entries[a]];
    place();
    ctx.changed();
  }

  function toggleDelete(e: Entry) {
    finishEditing(e);
    if (isNew(e)) {
      e.el.remove();
      entries = entries.filter((o) => o !== e);
      place();
    } else {
      e.deleted = !e.deleted;
      render(e);
    }
    ctx.changed();
  }

  const BUTTONS = '[data-cv-add], [data-cv-move], [data-cv-delete]';

  // Buttons act on pointerdown and cancel it, so an open textarea keeps focus
  // instead of blurring and re-rendering the entry out from under the click.
  function onPointerDown(ev: PointerEvent) {
    const btn = (ev.target as Element).closest<HTMLElement>(BUTTONS);
    if (!btn || ev.button !== 0 || !ctx.canEdit()) return;
    ev.preventDefault();
    if (btn.dataset.cvAdd) {
      const [key, index] = btn.dataset.cvAdd.split(':');
      add(key, Number(index));
      return;
    }
    const e = entryOf(btn);
    if (!e) return;
    if (btn.matches('[data-cv-delete]')) toggleDelete(e);
    else if (!e.deleted) move(e, Number(btn.dataset.cvMove));
  }

  function onClick(ev: MouseEvent) {
    const target = ev.target as Element;
    if (target.closest(BUTTONS)) {
      ev.preventDefault(); // handled on pointerdown
      return;
    }
    const e = entryOf(target);
    if (!e) return;
    if (target.closest('a[href]')) ev.preventDefault(); // edit, don't navigate
    if (!target.closest('textarea')) startEditing(e);
  }

  function onKeydown(ev: KeyboardEvent) {
    const e = entryOf(ev.target);
    if (e && e.before !== null && ev.key === 'Escape') {
      ev.preventDefault();
      finishEditing(e, true);
    }
  }

  // ── Saving ──

  function changedLists() {
    return Object.keys(CV_LISTS).filter((k) => orderChanged(k) || listEntries(k).some(isChanged));
  }

  async function changes() {
    const out: CvData = { ...data };
    for (const e of entries) if (!e.list) out[e.key] = e.value;
    for (const key of Object.keys(CV_LISTS)) {
      out[key] = listEntries(key).filter((e) => !e.deleted).map((e) => e.value);
    }
    const parts = [...entries.filter((e) => !e.list && isChanged(e)).map((e) => e.key), ...changedLists()];
    if (!parts.length) return { files: [], summary: [] };
    return { files: [{ path: file, text: formatCvJson(out) }], summary: [`cv (${parts.join(', ')})`] };
  }

  function discard() {
    for (const e of [...entries]) {
      if (isNew(e)) {
        e.el.remove();
        entries = entries.filter((o) => o !== e);
        continue;
      }
      e.before = null;
      e.text = null;
      e.error = null;
      e.deleted = false;
      e.value = e.original;
    }
    // Back to the original order.
    const blocks = entries.filter((e) => !e.list);
    entries = [...blocks, ...[...originalOrder.values()].flat()];
    for (const e of entries) render(e);
    place();
    ctx.changed();
  }

  return {
    load,
    finishPending: () => entries.forEach((e) => finishEditing(e)),
    changeCount: () =>
      entries.filter((e) => !e.list && isChanged(e)).length
      + Object.keys(CV_LISTS).reduce((n, k) => n + listEntries(k).filter(isChanged).length
        + (orderChanged(k) && !listEntries(k).some(isChanged) ? 1 : 0), 0),
    problem() {
      const bad = entries.find((e) => e.error && !e.deleted);
      return bad ? `Fix the ${bad.list ? `${CV_LISTS[bad.key].heading} entry` : bad.key} before saving: ${bad.error}` : null;
    },
    changes,
    markSaved() {
      for (const e of [...entries]) {
        if (e.deleted) {
          e.el.remove();
          entries = entries.filter((o) => o !== e);
          continue;
        }
        e.original = e.value;
        render(e);
      }
      rememberOrder();
      place();
      ctx.changed();
    },
    discard,
    teardown() {
      discard();
      root.querySelectorAll('.admin-add-slot').forEach((s) => s.remove());
      for (const e of entries) {
        e.el.classList.remove('admin-entry', 'admin-dirty', 'admin-deleted', 'admin-invalid', 'admin-editing');
        e.el.innerHTML = renderValue(e);
      }
      root.removeEventListener('pointerdown', onPointerDown, true);
      root.removeEventListener('click', onClick, true);
      root.removeEventListener('keydown', onKeydown, true);
      entries = [];
    },
  };
}
