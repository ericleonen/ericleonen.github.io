// Work page editing. Each entry is edited as its whole .md file (frontmatter:
// title, type, date, links; then the markdown description). In edit mode you
// can also add entries (hover between two), delete them, and add or remove
// their images (public/work/<id>/<caption>.<ext>).
//
// Cards re-sort into their section by type and date as you edit, the same way
// the build orders them, so the preview matches what will deploy.
import { parseDocument } from 'yaml';
import { escapeHtml, workCardHtml, type WorkLink } from '../lib/workCard';
import { listDir, readFile, type FileChange } from './github';
import { FRONTMATTER } from './fields';
import type { EditorContext, EditorPlugin } from './types';

const TYPES = ['research', 'project'] as const;
type WorkType = typeof TYPES[number];
const IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/gif';
const BIG_IMAGE = 2 * 1024 * 1024;
const DAY = 86_400_000;

interface Parsed {
  title: string;
  type: WorkType;
  date: Date;
  links?: WorkLink[];
  body: string;
}

interface Img {
  name: string;     // file name in public/work/<id>/
  src: string;      // what <img> shows (an object URL for new uploads)
  base64?: string;  // content to upload; set for new images only
  deleted: boolean;
}

interface Item {
  el: HTMLElement;
  id: string | null;           // null until a new entry is saved
  original: string | null;     // file text at load; null for new entries
  text: string;
  parsed: Parsed;              // last valid parse (decides where the card sits)
  error: string | null;        // why `text` doesn't parse, if it doesn't
  deleted: boolean;
  images: Img[];
  originalImages: string[];
  before: string | null;       // text when the open edit began; null if not editing
}

// ── Parsing, mirroring the work collection's schema in content.config.ts ──

function parseEntry(text: string): { parsed: Parsed } | { error: string } {
  const m = text.match(FRONTMATTER);
  if (!m) return { error: 'Start with frontmatter: a "---" line, title/type/date, then another "---".' };
  const doc = parseDocument(m[1], { customTags: ['timestamp'] });
  if (doc.errors.length) return { error: `YAML: ${doc.errors[0].message.split('\n')[0]}` };
  const d = doc.toJS() ?? {};
  if (typeof d.title !== 'string' || !d.title.trim()) return { error: 'title: needs some text.' };
  if (!TYPES.includes(d.type)) return { error: 'type: must be research or project.' };
  const rawDate = String((doc.get('date', true) as { source?: string } | undefined)?.source ?? '');
  if (!(d.date instanceof Date) || isNaN(d.date.valueOf()) || !d.date.toISOString().startsWith(rawDate)) {
    return { error: 'date: must be a real date like 2026-03-07, without quotes.' };
  }
  if (d.links != null) {
    const ok = Array.isArray(d.links) && d.links.every((l: unknown) =>
      !!l && typeof (l as WorkLink).label === 'string' && typeof (l as WorkLink).url === 'string');
    if (!ok) return { error: 'links: must be a list of { label: "…", url: "…" }.' };
  }
  return { parsed: { title: d.title, type: d.type, date: d.date, links: d.links ?? undefined, body: text.slice(m[0].length) } };
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const todayUTC = () => new Date(isoDay(new Date()));

function template(type: WorkType, date: Date) {
  return `---
title: "Untitled"
type: ${type}
date: ${isoDay(date)}
# links:
#   - { label: "paper", url: "https://…" }
---

Describe it in a sentence or two of markdown.
`;
}

const slugify = (title: string) =>
  title.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'untitled';

/** Image captions are file names, so keep them legal on every OS. */
const safeName = (caption: string) => caption.replace(/[\\/:*?"<>|#%]+/g, '-').replace(/\s+/g, ' ').trim();

const readBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

export function createWorkPlugin(): EditorPlugin {
  let ctx: EditorContext;
  let items: Item[] = [];
  let root: HTMLElement;

  const lists = () => new Map(TYPES.map((t) => [t, root.querySelector<HTMLElement>(`[data-work-list="${t}"]`)!]));
  const itemOf = (target: EventTarget | null) => {
    const el = target instanceof Element ? target.closest<HTMLElement>('.work-card') : null;
    return el ? items.find((i) => i.el === el) : undefined;
  };
  const imgDir = (it: Item) => `public/work/${it.id ?? newId(it)}`;
  const isNew = (it: Item) => it.original === null;
  const imagesChanged = (it: Item) =>
    it.images.some((im) => im.deleted || im.base64) || it.images.length !== it.originalImages.length;
  const isChanged = (it: Item) =>
    isNew(it) ? !it.deleted : it.deleted || it.text !== it.original || imagesChanged(it);

  /** The id (file name) a new entry gets when saved: its title, made unique. */
  function newId(it: Item): string {
    const taken = new Set(items.filter((o) => o.id).map((o) => o.id!));
    for (const other of items) {
      if (other === it) break;
      if (isNew(other) && !other.deleted) taken.add(newId(other));
    }
    const slug = slugify(it.parsed.title);
    let id = slug;
    for (let n = 2; taken.has(id); n++) id = `${slug}-${n}`;
    return id;
  }

  // ── Loading ──

  async function load(context: EditorContext) {
    ctx = context;
    if (!items.length) {
      root = document.querySelector<HTMLElement>('[data-work-editor]')!;
      items = [...root.querySelectorAll<HTMLElement>('.work-card')].map((el) => {
        const id = el.dataset.workId!;
        const images = [...el.querySelectorAll<HTMLImageElement>('.work-images img')].map((img) => ({
          name: decodeURIComponent(img.getAttribute('src')!.split('/').pop()!),
          src: img.getAttribute('src')!,
          deleted: false,
        }));
        return {
          el, id, original: '', text: '', parsed: null as unknown as Parsed, error: null, deleted: false,
          images, originalImages: images.map((i) => i.name), before: null,
        };
      });
      root.addEventListener('pointerdown', onPointerDown, true);
      root.addEventListener('click', onClick, true);
      root.addEventListener('keydown', onKeydown, true);
    }
    // (Re)read every existing entry's file as of the page's commit.
    await Promise.all(items.filter((it) => it.id).map(async (it) => {
      const file = it.el.dataset.workFile ?? `src/content/work/${it.id}.md`;
      it.original = it.text = await readFile(ctx.token, file, ctx.base);
      const result = parseEntry(it.text);
      if ('error' in result) throw new Error(`${file}: ${result.error}`);
      it.parsed = result.parsed;
    }));
    for (const it of items) render(it);
    place();
  }

  // ── Rendering ──

  function imagesHtml(it: Item) {
    const tiles = it.images.map((im, i) => `
      <div class="admin-img group relative h-24 shrink-0 rounded overflow-hidden border ${im.deleted ? 'admin-img-deleted' : ''} ${im.base64 ? 'admin-img-new' : ''}">
        <img src="${escapeHtml(im.src)}" alt="${escapeHtml(im.name)}" class="h-full w-auto object-cover" />
        <div class="pointer-events-none absolute inset-x-0 bottom-0 bg-black/60 px-2 py-1">
          <p class="text-xs text-white leading-tight">${escapeHtml(im.name.replace(/\.[^.]+$/, ''))}</p>
        </div>
        <button type="button" data-img-toggle="${i}" title="${im.deleted ? 'keep this image' : 'remove this image'}"
          class="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-white/90 text-sm leading-none text-gray-700 shadow hover:bg-red-100 hover:text-red-700">${im.deleted ? '↺' : '×'}</button>
      </div>`).join('');
    return `<div class="work-images flex gap-2 overflow-x-auto pb-1">${tiles}
      <button type="button" data-img-add class="flex h-24 w-24 shrink-0 items-center justify-center rounded border border-dashed border-gray-400 text-xs text-gray-500 hover:border-orange-400 hover:text-orange-600">+ image</button>
    </div>`;
  }

  function render(it: Item) {
    const editing = it.before !== null;
    const label = isNew(it) ? `new · src/content/work/${newId(it)}.md` : '';
    const bar = `<div class="admin-work-bar mb-3 flex items-center gap-3 text-xs text-gray-500">
      <span class="min-w-0 truncate">${escapeHtml(label)}</span>
      <button type="button" data-work-delete class="ml-auto rounded-sm px-2 py-0.5 ${it.deleted ? 'bg-gray-200 text-gray-700' : 'text-red-600 hover:bg-red-50'}">${it.deleted ? 'restore' : 'delete'}</button>
    </div>`;
    let content: string;
    if (editing) {
      content = `${imagesHtml(it)}<textarea class="admin-work-raw mt-3" spellcheck="true">${escapeHtml(it.text)}</textarea>
        <p class="admin-work-error mt-1 text-xs text-red-600">${escapeHtml(it.error ?? '')}</p>`;
    } else if (it.error) {
      content = `${imagesHtml(it)}<pre class="admin-work-invalid mt-3">${escapeHtml(it.text)}</pre>
        <p class="admin-work-error mt-1 text-xs text-red-600">${escapeHtml(it.error)} Click to fix.</p>`;
    } else {
      content = workCardHtml({ ...it.parsed, images: [] }, imagesHtml(it));
    }
    it.el.innerHTML = bar + content;
    it.el.classList.toggle('admin-dirty', isChanged(it));
    it.el.classList.toggle('admin-deleted', it.deleted);
    it.el.classList.toggle('admin-invalid', !!it.error);
    it.el.classList.toggle('admin-editing', editing);
    if (editing) {
      const ta = it.el.querySelector('textarea')!;
      const fit = () => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`; };
      ta.addEventListener('input', fit);
      ta.addEventListener('blur', () => finishEditing(it));
      requestAnimationFrame(fit);
    }
  }

  /** Puts each card in its section, newest first, with "add" slots between. */
  function place() {
    root.querySelectorAll('.work-add-slot').forEach((s) => s.remove());
    for (const [type, list] of lists()) {
      const cards = items.filter((it) => it.parsed.type === type)
        .sort((a, b) => b.parsed.date.valueOf() - a.parsed.date.valueOf());
      const empty = list.querySelector('.work-empty');
      cards.forEach((it, i) => {
        list.insertBefore(slot(type, i), empty);
        list.insertBefore(it.el, empty);
      });
      list.insertBefore(slot(type, cards.length), empty);
    }
  }

  function slot(type: WorkType, index: number) {
    const el = document.createElement('div');
    el.className = 'work-add-slot';
    el.innerHTML = `<button type="button" data-add="${type}:${index}"><span>+ add ${type}</span></button>`;
    return el;
  }

  // ── Editing ──

  function startEditing(it: Item) {
    if (!ctx.canEdit() || it.before !== null || it.deleted) return;
    for (const other of items) if (other !== it) finishEditing(other);
    it.before = it.text;
    render(it);
    const ta = it.el.querySelector('textarea')!;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function finishEditing(it: Item, cancel = false) {
    if (it.before === null) return;
    const ta = it.el.querySelector('textarea');
    const text = cancel ? it.before : (ta?.value ?? it.text);
    it.before = null;
    it.text = text;
    const result = parseEntry(text);
    if ('error' in result) {
      it.error = result.error;
    } else {
      it.error = null;
      it.parsed = result.parsed;
    }
    render(it);
    place();
    ctx.changed();
  }

  function add(type: WorkType, index: number) {
    if (!ctx.canEdit()) return;
    const cards = items.filter((it) => it.parsed.type === type)
      .sort((a, b) => b.parsed.date.valueOf() - a.parsed.date.valueOf());
    // A date that sorts the new entry where you clicked.
    const above = cards[index - 1]?.parsed.date.valueOf();
    const below = cards[index]?.parsed.date.valueOf();
    const today = todayUTC().valueOf();
    const date = new Date(
      above !== undefined && below !== undefined ? Math.floor((above + below) / 2 / DAY) * DAY
      : below !== undefined ? Math.max(today, below)
      : above !== undefined ? above - DAY
      : today);
    const text = template(type, date);
    const parsed = (parseEntry(text) as { parsed: Parsed }).parsed;
    const el = document.createElement('article');
    el.className = 'work-card';
    const it: Item = {
      el, id: null, original: null, text, parsed, error: null, deleted: false,
      images: [], originalImages: [], before: null,
    };
    // Insert right after the card above, so a same-date neighbour can't jump ahead.
    items.splice(above !== undefined ? items.indexOf(cards[index - 1]) + 1 : 0, 0, it);
    place();
    startEditing(it);
    ctx.changed();
  }

  function toggleDelete(it: Item) {
    if (!ctx.canEdit()) return;
    finishEditing(it);
    if (isNew(it)) {
      // Never saved: just drop it.
      it.el.remove();
      items = items.filter((o) => o !== it);
      place();
    } else {
      it.deleted = !it.deleted;
      render(it);
    }
    ctx.changed();
  }

  async function addImages(it: Item) {
    finishEditing(it);
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = IMAGE_TYPES;
    input.multiple = true;
    input.addEventListener('change', async () => {
      for (const file of input.files ?? []) {
        const ext = (file.name.match(/\.[a-z0-9]+$/i)?.[0] ?? '.png').toLowerCase();
        const suggested = file.name.replace(/\.[^.]+$/, '');
        const caption = prompt(`Caption for ${file.name} (shown on hover, and used as the file name):`, suggested);
        if (caption === null || !safeName(caption)) continue;
        if (file.size > BIG_IMAGE && !confirm(
          `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB. Big images slow the page down; a .webp under 500 KB is plenty. Upload anyway?`)) continue;
        let name = safeName(caption) + ext;
        for (let n = 2; it.images.some((im) => im.name === name && !im.deleted); n++) name = `${safeName(caption)} (${n})${ext}`;
        it.images.push({ name, src: URL.createObjectURL(file), base64: await readBase64(file), deleted: false });
      }
      it.images.sort((a, b) => a.name.localeCompare(b.name));
      render(it);
      ctx.changed();
    });
    input.click();
  }

  function toggleImage(it: Item, index: number) {
    finishEditing(it);
    const im = it.images[index];
    if (im.base64) it.images.splice(index, 1); // never uploaded: just drop it
    else im.deleted = !im.deleted;
    render(it);
    ctx.changed();
  }

  /** On the wide layout, a click on the half-hidden section only scrolls it into view (work.astro). */
  function inHiddenSection(target: Element) {
    const section = target.closest<HTMLElement>('.work-section');
    const scroller = root;
    if (!section || scroller.scrollWidth <= scroller.clientWidth) return false;
    const box = section.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    return box.left < view.left - 1 || box.right > view.right + 1;
  }

  const BUTTONS = '[data-add], [data-work-delete], [data-img-add], [data-img-toggle]';

  // Buttons act on pointerdown and cancel it, so focus stays put: otherwise the
  // open textarea's blur would re-render the card out from under the click.
  function onPointerDown(e: PointerEvent) {
    const target = e.target as Element;
    const btn = target.closest<HTMLElement>(BUTTONS);
    if (!btn || e.button !== 0 || inHiddenSection(target) || !ctx.canEdit()) return;
    e.preventDefault();
    if (btn.dataset.add) {
      const [type, index] = btn.dataset.add.split(':');
      add(type as WorkType, Number(index));
      return;
    }
    const it = itemOf(btn);
    if (!it) return;
    if (btn.matches('[data-work-delete]')) toggleDelete(it);
    else if (it.deleted) return;
    else if (btn.matches('[data-img-add]')) addImages(it);
    else toggleImage(it, Number(btn.dataset.imgToggle));
  }

  function onClick(e: MouseEvent) {
    const target = e.target as Element;
    if (inHiddenSection(target)) return;
    if (target.closest(BUTTONS)) {
      e.preventDefault(); // handled on pointerdown
      return;
    }
    const it = itemOf(target);
    if (!it) return;
    if (target.closest('a[href]')) e.preventDefault(); // edit, don't navigate
    if (!it.deleted && !target.closest('textarea, .work-images')) startEditing(it);
  }

  function onKeydown(e: KeyboardEvent) {
    const it = itemOf(e.target);
    if (it && it.before !== null && e.key === 'Escape') {
      e.preventDefault();
      finishEditing(it, true);
    }
  }

  // ── Saving ──

  async function changes() {
    const files: FileChange[] = [];
    const summary: string[] = [];
    for (const it of items.filter(isChanged)) {
      const id = it.id ?? newId(it);
      const md = `src/content/work/${id}.md`;
      if (it.deleted) {
        files.push({ path: md, delete: true });
        for (const name of await listDir(ctx.token, imgDir(it), ctx.base)) {
          files.push({ path: `${imgDir(it)}/${name}`, delete: true });
        }
        summary.push(`delete work/${id}`);
        continue;
      }
      const what: string[] = [];
      if (it.text !== it.original) {
        files.push({ path: md, text: it.text });
        what.push(isNew(it) ? 'new' : 'text');
      }
      const added = it.images.filter((im) => im.base64 && !im.deleted);
      const removed = it.images.filter((im) => im.deleted);
      for (const im of added) files.push({ path: `${imgDir(it)}/${im.name}`, base64: im.base64! });
      for (const im of removed) files.push({ path: `${imgDir(it)}/${im.name}`, delete: true });
      if (added.length) what.push(`+${added.length} image${added.length > 1 ? 's' : ''}`);
      if (removed.length) what.push(`-${removed.length} image${removed.length > 1 ? 's' : ''}`);
      summary.push(`work/${id} (${what.join(', ')})`);
    }
    return { files, summary };
  }

  function markSaved() {
    for (const it of [...items]) {
      if (it.deleted) {
        it.el.remove();
        items = items.filter((o) => o !== it);
        continue;
      }
      if (!it.id) {
        it.id = newId(it);
        it.el.dataset.workId = it.id;
        it.el.dataset.workFile = `src/content/work/${it.id}.md`;
      }
      it.original = it.text;
      it.images = it.images.filter((im) => !im.deleted).map((im) => ({ ...im, base64: undefined }));
      it.originalImages = it.images.map((im) => im.name);
      render(it);
    }
    place();
    ctx.changed();
  }

  function discard() {
    for (const it of [...items]) {
      if (isNew(it)) {
        it.el.remove();
        items = items.filter((o) => o !== it);
        continue;
      }
      it.before = null;
      it.text = it.original!;
      it.error = null;
      it.parsed = (parseEntry(it.text) as { parsed: Parsed }).parsed;
      it.deleted = false;
      it.images = it.originalImages.map((name) => it.images.find((im) => im.name === name && !im.base64)!);
      it.images.forEach((im) => { im.deleted = false; });
      render(it);
    }
    place();
    ctx.changed();
  }

  return {
    load,
    finishPending: () => items.forEach((it) => finishEditing(it)),
    changeCount: () => items.filter(isChanged).length,
    problem() {
      const bad = items.find((it) => it.error && !it.deleted);
      return bad ? `Fix the frontmatter in "${bad.parsed.title}" before saving: ${bad.error}` : null;
    },
    changes,
    markSaved,
    discard,
    teardown() {
      discard();
      root.querySelectorAll('.work-add-slot').forEach((s) => s.remove());
      for (const it of items) {
        it.el.classList.remove('admin-dirty', 'admin-deleted', 'admin-invalid', 'admin-editing');
        it.el.innerHTML = workCardHtml({
          ...it.parsed,
          images: it.images.map((im) => ({ src: im.src, alt: im.name.replace(/\.[^.]+$/, '') })),
        });
      }
      root.removeEventListener('pointerdown', onPointerDown, true);
      root.removeEventListener('click', onClick, true);
      root.removeEventListener('keydown', onKeydown, true);
      items = [];
    },
  };
}
