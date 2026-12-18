// Editable text fields: elements marked data-edit="<frontmatter key path>" (or
// "body" for the markdown body) inside an ancestor with
// data-edit-file="<repo path of the .md file>". data-edit-kind="markdown" makes
// a field multi-line markdown; the default is a single line of plain text.
// Clicking a field swaps it for its raw source, edited in place.
import { parseDocument } from 'yaml';
import { renderMarkdown } from '../lib/markdown';
import { readFile } from './github';
import type { EditorContext, EditorPlugin } from './types';

type Kind = 'text' | 'markdown';

interface Field {
  el: HTMLElement;
  file: string;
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

export const FRONTMATTER = /^---\r?\n([\s\S]*?\r?\n)---(?:\r?\n|$)/;
const tidyMarkdown = (text: string) => text.trim();

export function createFieldsPlugin(): EditorPlugin {
  let ctx: EditorContext;
  let fields: Field[] = [];
  let sources = new Map<string, Source>();

  // ── Loading and building files ──

  async function load(context: EditorContext) {
    ctx = context;
    const els = [...document.querySelectorAll<HTMLElement>('[data-edit]')];
    const fileOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-edit-file]')?.dataset.editFile;
    const files = [...new Set(els.map(fileOf).filter((f): f is string => !!f))];

    sources = new Map(await Promise.all(files.map(async (file) => {
      const text = await readFile(ctx.token, file, ctx.base);
      const match = text.match(FRONTMATTER);
      if (!match) throw new Error(`${file} has no frontmatter.`);
      return [file, { frontmatter: match[1], body: text.slice(match[0].length) }] as const;
    })));
    const docs = new Map([...sources].map(([file, src]) => [file, parseDocument(src.frontmatter)]));

    const first = fields.length === 0;
    fields = [];
    for (const el of els) {
      const file = fileOf(el);
      const key = el.dataset.edit!;
      const kind = (el.dataset.editKind ?? 'text') as Kind;
      const path = key.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p));
      const raw = !file ? undefined : key === 'body' ? sources.get(file)!.body : docs.get(file)!.getIn(path);
      if (!file || typeof raw !== 'string') {
        console.warn(`[admin] ${key} (${file ?? 'no data-edit-file'}) is not editable text; leaving it read-only.`);
        continue;
      }
      const value = kind === 'markdown' ? tidyMarkdown(raw) : raw;
      fields.push({ el, file, key, path, kind, original: value, value, before: null });
    }
    if (first) {
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKeydown, true);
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
    const body = bodyField ? src.body.match(/^\s*/)![0] + bodyField.value + '\n' : src.body;
    return `---\n${frontmatter}---\n${body}`;
  }

  const changedFields = () => fields.filter((f) => f.value !== f.original);

  async function changes() {
    const byFile = new Map<string, Field[]>();
    for (const f of changedFields()) byFile.set(f.file, [...(byFile.get(f.file) ?? []), f]);
    return {
      files: [...byFile].map(([path, fs]) => ({ path, text: buildFile(path, fs) })),
      summary: [...byFile].map(([path, fs]) =>
        `${path.replace(/^src\/content\//, '')} (${fs.map((f) => f.key).join(', ')})`),
    };
  }

  // ── In-place editing ──

  function render(f: Field) {
    if (f.kind === 'markdown') f.el.innerHTML = renderMarkdown(f.value);
    else f.el.textContent = f.value;
  }

  function startEditing(f: Field) {
    if (!ctx.canEdit() || f.before !== null) return;
    f.before = f.value;
    f.el.textContent = f.value; // raw source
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

  function updateDirty() {
    for (const f of fields) f.el.classList.toggle('admin-dirty', f.value !== f.original);
    ctx.changed();
  }

  const fieldOf = (target: EventTarget | null) =>
    target instanceof Element ? fields.find((f) => f.el === target.closest('[data-edit]')) : undefined;

  function onFieldBlur(e: FocusEvent) {
    const f = fieldOf(e.currentTarget);
    if (f) finishEditing(f);
  }

  function onClick(e: MouseEvent) {
    const f = fieldOf(e.target);
    if (!f) return;
    e.preventDefault(); // don't follow links inside editable text
    startEditing(f);
  }

  function onKeydown(e: KeyboardEvent) {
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

  return {
    load,
    finishPending: () => fields.forEach((f) => finishEditing(f)),
    changeCount: () => changedFields().length,
    problem: () => null,
    changes,
    markSaved() {
      for (const f of fields) f.original = f.value;
      updateDirty();
    },
    discard() {
      for (const f of fields) {
        stopEditing(f);
        f.value = f.original;
        render(f);
      }
      updateDirty();
    },
    teardown() {
      for (const f of fields) {
        stopEditing(f);
        f.value = f.original;
        render(f);
        f.el.classList.remove('admin-dirty');
      }
      fields = [];
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeydown, true);
    },
  };
}
