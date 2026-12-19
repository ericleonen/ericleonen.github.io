// HTML for the CV page, from src/content/cv.json. Plain strings rather than
// Astro markup so the admin editor (src/admin/cv.ts) renders exactly the same
// thing in the browser. Also holds the shape each part of the CV must have,
// which the editor checks edits against.
import { escapeHtml as esc } from './workCard';

export type CvData = Record<string, unknown>;

const LINK = 'transition-colors duration-100 px-1 -mx-1 rounded-sm font-medium text-blue-500 hover:bg-blue-200';
/** LaTeX-style "--" (kept for the PDF generator) shown as an en dash. */
const dash = (s: string) => esc(s.replace(/--/g, '–'));
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const link = (href: string, text: string) =>
  `<a href="${esc(href)}" class="${LINK}" target="_blank" rel="noopener noreferrer">${text}</a>`;

/**
 * A line with text on the left and a date/place on the right. The right side
 * never wraps; on phones it drops below the left side instead of squeezing it.
 */
const row = (left: string, right: string, leftClass: string, rightClass = 'text-sm text-gray-500') =>
  `<div class="flex flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
    <span class="min-w-0 ${leftClass}">${left}</span>${right ? `<span class="${rightClass} sm:shrink-0 sm:whitespace-nowrap">${right}</span>` : ''}
  </div>`;

const place = (e: Record<string, unknown>) => [str(e.organization), str(e.location)].filter(Boolean).map(esc).join(', ');

type Obj = Record<string, unknown>;

/** Every editable part of the CV: how to show it, and what it must contain. */
export interface CvPart {
  render(value: unknown): string;
  /** Required and optional text fields, and list-of-text fields, for an object part. */
  fields?: { required: string[]; optional?: string[]; lists?: string[]; requiredLists?: string[] };
  /** A new entry for list parts. */
  template?: Obj;
}

export const CV_BLOCKS: Record<string, CvPart> = {
  contact: {
    fields: { required: ['location', 'phone', 'email', 'github', 'linkedin'], optional: ['site'] },
    render: (v) => {
      const c = v as Obj;
      return `${esc(str(c.location))} · ${esc(str(c.phone))} · ${esc(str(c.email).replace('@', ' [at] '))} · ${link(`https://${str(c.github)}`, esc(str(c.github)))} · ${link(`https://${str(c.linkedin)}`, 'LinkedIn')}`;
    },
  },
  interests: {
    render: (v) => `<p class="text-sm">${strs(v).map(esc).join(', ')}</p>`,
  },
  skills: {
    render: (v) => `<div class="space-y-1">${Object.entries(v as Obj).map(([cat, items]) =>
      `<p class="text-sm"><span class="font-medium">${esc(cat)}:</span> ${strs(items).map(esc).join(', ')}</p>`).join('')}</div>`,
  },
};

export const CV_LISTS: Record<string, CvPart & { heading: string }> = {
  education: {
    heading: 'education',
    fields: { required: ['institution', 'location', 'degree', 'graduated'], optional: ['gpa'], lists: ['coursework'] },
    template: { institution: 'School', location: 'City, ST', degree: 'Degree', graduated: 'Sep. 2027 -- Jun. 2029' },
    render: (v) => {
      const e = v as Obj;
      const coursework = strs(e.coursework);
      return row(esc(str(e.institution)), esc(str(e.location)), 'font-medium')
        + row(esc(str(e.degree)), dash(str(e.graduated)), 'text-sm')
        + (str(e.gpa) ? `<p class="text-sm mt-1">GPA: ${esc(str(e.gpa))}</p>` : '')
        + (coursework.length ? `<p class="text-sm text-gray-500 mt-1"><span class="italic">Relevant Coursework:</span> ${coursework.map(esc).join(', ')}</p>` : '');
    },
  },
  research: {
    heading: 'research experience',
    fields: { required: ['title', 'dates'], optional: ['link', 'organization', 'location'], requiredLists: ['bullets'] },
    template: { title: 'New research', organization: 'Organization', location: 'City, ST', dates: 'Jan. 2027 -- Present', bullets: ['What you did and found'] },
    render: (v) => {
      const r = v as Obj;
      const title = str(r.link) ? link(str(r.link), esc(str(r.title))) : `<span class="font-medium">${esc(str(r.title))}</span>`;
      return `<p>${title}</p>`
        + row(place(r), dash(str(r.dates)), 'text-sm text-gray-500 italic')
        + `<ul class="mt-1 list-disc list-outside pl-5 text-sm space-y-0.5">${strs(r.bullets).map((b) => `<li>${dash(b)}</li>`).join('')}</ul>`;
    },
  },
  awards: {
    heading: 'honors & awards',
    fields: { required: ['title', 'organization', 'dates'], optional: ['note'] },
    template: { title: 'New award', organization: 'Organization', dates: 'Jan. 2027' },
    render: (v) => {
      const a = v as Obj;
      return row(esc(str(a.title)), dash(str(a.dates)), 'font-medium')
        + row(esc(str(a.organization)), esc(str(a.note)), 'text-sm text-gray-500 italic');
    },
  },
  teaching: {
    heading: 'teaching experience',
    fields: { required: ['title', 'organization', 'location', 'dates', 'courses'], lists: ['bullets'] },
    template: { title: 'New position', organization: 'Organization', location: 'City, ST', dates: 'Jan. 2027 -- Present', courses: 'Courses' },
    render: (v) => {
      const t = v as Obj;
      return row(esc(str(t.title)), dash(str(t.dates)), 'font-medium')
        + `<span class="text-sm text-gray-500 italic">${place(t)}</span>`
        + `<p class="text-sm">${dash(str(t.courses))}</p>`;
    },
  },
};

/**
 * Checks an edited part of the CV and tidies it (numbers become text, so
 * `gpa: 4.0` works). Returns the cleaned value, or a message saying what's wrong.
 */
export function checkCvPart(key: string, value: unknown): { value: unknown } | { error: string } {
  const isStrList = (v: unknown) => Array.isArray(v) && v.every((x) => ['string', 'number'].includes(typeof x));
  const toStrList = (v: unknown[]) => v.map(String);

  if (key === 'interests') {
    return isStrList(value) ? { value: toStrList(value as unknown[]) } : { error: 'Must be a list: one "- interest" per line.' };
  }
  if (key === 'skills') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'Must be "Category: [skill, skill]" lines.' };
    const out: Obj = {};
    for (const [cat, items] of Object.entries(value)) {
      if (!isStrList(items)) return { error: `${cat}: must be a list of skills, like [Python, R].` };
      out[cat] = toStrList(items as unknown[]);
    }
    return { value: out };
  }

  const part = CV_BLOCKS[key] ?? CV_LISTS[key];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'Must be "field: value" lines.' };
  const { required, optional = [], lists = [], requiredLists = [] } = part.fields!;
  const out: Obj = { ...(value as Obj) };
  for (const f of [...required, ...optional]) {
    const v = out[f];
    if (v == null || v === '') {
      if (required.includes(f)) return { error: `${f}: is required.` };
      delete out[f];
    } else if (typeof v === 'string' || typeof v === 'number') {
      out[f] = String(v);
    } else {
      return { error: `${f}: must be text.` };
    }
  }
  for (const f of [...lists, ...requiredLists]) {
    const v = out[f];
    if (v == null || (Array.isArray(v) && !v.length)) {
      if (requiredLists.includes(f)) return { error: `${f}: needs at least one "- item".` };
      delete out[f];
    } else if (isStrList(v)) {
      out[f] = toStrList(v as unknown[]);
    } else {
      return { error: `${f}: must be a list, one "- item" per line.` };
    }
  }
  return { value: out };
}

/**
 * cv.json as text: two-space JSON, but lists of short words on one line, as
 * the file has always been written.
 */
export function formatCvJson(data: CvData): string {
  const fmt = (v: unknown, indent: string): string => {
    if (Array.isArray(v)) {
      if (!v.length) return '[]';
      if (v.every((x) => typeof x !== 'object' || x === null)) {
        // Lists of short words (skills) on one line; lists of phrases one per line.
        if (v.every((x) => String(x).length <= 16)) return `[${v.map((x) => JSON.stringify(x)).join(', ')}]`;
      }
      const inner = indent + '  ';
      return `[\n${v.map((x) => inner + fmt(x, inner)).join(',\n')}\n${indent}]`;
    }
    if (v && typeof v === 'object') {
      const entries = Object.entries(v);
      if (!entries.length) return '{}';
      const inner = indent + '  ';
      return `{\n${entries.map(([k, x]) => `${inner}${JSON.stringify(k)}: ${fmt(x, inner)}`).join(',\n')}\n${indent}}`;
    }
    return JSON.stringify(v);
  };
  return fmt(data, '') + '\n';
}
