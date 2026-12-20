// One markdown renderer for both the build and the admin editor's live
// preview, so what you see while editing is what gets deployed.
import { Marked } from 'marked';
import { markedSmartypants } from 'marked-smartypants';

const md = new Marked(markedSmartypants());

export const renderMarkdown = (text: string) => md.parse(text, { async: false });

/** Markdown for a single line (no surrounding <p>): citations, quiz questions. */
export const renderInline = (text: string) => md.parseInline(text, { async: false });
