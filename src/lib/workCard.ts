// HTML for one entry on the work page. Plain strings rather than an Astro
// component so the admin editor can render exactly the same card in the browser.
import { renderMarkdown } from './markdown';

export interface WorkImage { src: string; alt: string }
export interface WorkLink { label: string; url: string }

export interface WorkCardData {
  title: string;
  date: Date;
  links?: WorkLink[];
  images: WorkImage[];
  body: string; // markdown
}

const LINK = 'transition-colors duration-100 px-1 -mx-1 rounded-sm font-medium text-blue-500 hover:bg-blue-200';

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** "Dec 2025". UTC, because frontmatter dates are midnight UTC. */
export const formatWorkDate = (date: Date) =>
  date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', timeZone: 'UTC' });

export function workImagesHtml(images: WorkImage[], extra = ''): string {
  if (!images.length && !extra) return '';
  return `<div class="work-images flex gap-2 overflow-x-auto pb-1">${images.map((img) => `
    <div class="group relative h-24 shrink-0 rounded overflow-hidden border">
      <img src="${escapeHtml(img.src)}" alt="${escapeHtml(img.alt)}" loading="lazy" decoding="async" class="h-full w-auto object-cover" />
      <div class="pointer-events-none absolute inset-x-0 bottom-0 bg-black/60 px-2 py-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
        <p class="text-xs text-white leading-tight">${escapeHtml(img.alt)}</p>
      </div>
    </div>`).join('')}${extra}</div>`;
}

export function workCardHtml(d: WorkCardData, imagesHtml = workImagesHtml(d.images)): string {
  const links = (d.links ?? []).map((l) =>
    `<a href="${escapeHtml(l.url)}" class="${LINK}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label)}</a>`).join('');
  return `<div class="flex flex-col gap-3">
  ${imagesHtml}
  <div class="min-w-0">
    <h3 class="font-medium">${escapeHtml(d.title)}</h3>
    <div class="flex flex-wrap items-baseline gap-x-3 text-sm mt-1">
      <span class="text-xs text-gray-400 shrink-0">${formatWorkDate(d.date)}</span>
      ${links}
    </div>
    <div class="text-sm text-gray-700 mt-3 prose prose-sm prose-gray max-w-none">${renderMarkdown(d.body)}</div>
  </div>
</div>`;
}
