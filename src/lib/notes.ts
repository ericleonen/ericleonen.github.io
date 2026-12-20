// eric's notes: one markdown file per paper in src/content/notes/<slug>.md
// (the file name is the URL: /notes/<slug>). The format:
//
//   ---
//   title: "Minimum Wages and Employment"
//   authors: "Card & Krueger (1994)"        ← the preview line in the list
//   citation: >-                            ← full APA/MLA citation; *italics* work
//     Card, D., & Krueger, A. B. (1994). Minimum wages and employment: ...
//   read: 2026-12-20                        ← when you read it; newest first
//   ---
//
//   Your summary, in markdown.
//
//   ## Quiz
//
//   ### A question?
//   - [ ] a wrong answer
//   - [x] the right answer
//   - [ ] another wrong answer
//
//   > Optional explanation, shown after answering.
//
// Everything before "## Quiz" is the summary. Under it, each "###" heading is a
// question, its "- [ ]" / "- [x]" lines are the choices (exactly one [x]), and
// any "> " lines are the explanation. Shared by the build and the admin editor.
import { renderInline, renderMarkdown } from './markdown';
import { escapeHtml } from './workCard';

export interface NoteData {
  title: string;
  authors: string;
  citation: string;
  read: Date;
}

export interface QuizQuestion {
  prompt: string;      // HTML
  choices: string[];   // HTML
  answer: number;      // index into choices
  explanation: string; // HTML ('' if none)
}

/** Splits a note's body into its summary and quiz, or explains what's wrong with the quiz. */
export function parseNoteBody(body: string): { summary: string; quiz: QuizQuestion[] } | { error: string } {
  const lines = body.split(/\r?\n/);
  const quizAt = lines.findIndex((l) => /^##\s+quiz\s*$/i.test(l.trim()));
  const summary = (quizAt < 0 ? lines : lines.slice(0, quizAt)).join('\n').trim();
  if (quizAt < 0) return { summary, quiz: [] };

  const quiz: QuizQuestion[] = [];
  let q: { prompt: string; choices: string[]; answers: number[]; explanation: string[]; line: number } | null = null;
  const finish = (): string | null => {
    if (!q) return null;
    const where = `Question ${quiz.length + 1} ("${q.prompt.slice(0, 40)}")`;
    if (q.choices.length < 2) return `${where} needs at least two "- [ ]" choices.`;
    if (q.answers.length !== 1) return `${where} needs exactly one "- [x]" right answer (it has ${q.answers.length}).`;
    quiz.push({
      prompt: renderInline(q.prompt),
      choices: q.choices.map((c) => renderInline(c)),
      answer: q.answers[0],
      explanation: q.explanation.length ? renderMarkdown(q.explanation.join('\n')) : '',
    });
    return null;
  };

  for (const [i, raw] of lines.slice(quizAt + 1).entries()) {
    const line = raw.trim();
    const lineNo = quizAt + i + 2;
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^###\s+(.+)$/))) {
      const err = finish();
      if (err) return { error: err };
      q = { prompt: m[1].trim(), choices: [], answers: [], explanation: [], line: lineNo };
    } else if ((m = line.match(/^[-*]\s+\[( |x|X)\]\s+(.+)$/))) {
      if (!q) return { error: `Line ${lineNo}: a choice before any "### question".` };
      if (m[1] !== ' ') q.answers.push(q.choices.length);
      q.choices.push(m[2].trim());
    } else if ((m = line.match(/^>\s?(.*)$/))) {
      if (!q) return { error: `Line ${lineNo}: an explanation before any "### question".` };
      q.explanation.push(m[1]);
    } else if (line) {
      return { error: `Line ${lineNo}: under "## Quiz", lines should be "### question", "- [ ] choice", "- [x] right choice" or "> explanation".` };
    }
  }
  const err = finish();
  if (err) return { error: err };
  return { summary, quiz };
}

export const formatReadDate = (date: Date) =>
  date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

/** One row of the list on /notes. */
export function noteListItemHtml(slug: string, d: Pick<NoteData, 'title' | 'authors'>): string {
  return `<a href="/notes/${escapeHtml(slug)}" class="block group">
    <h3 class="font-medium group-hover:text-blue-500 transition-colors duration-100">${escapeHtml(d.title)}</h3>
    <p class="text-sm text-gray-500 mt-1">${escapeHtml(d.authors)}</p>
  </a>`;
}

const heading = (text: string) =>
  `<h2 class="text-lg font-semibold mb-3"><span class="inline-block -rotate-1 px-1 -mx-0.5 rounded-[0.4em_0.7em_0.5em_0.6em] lowercase bg-orange-200">${text}</span></h2>`;

/** A note's page: title, citation, eric's summary, then the quiz (mounted by lib/quiz.ts). */
export function noteHtml(d: NoteData, body: { summary: string; quiz: QuizQuestion[] }): string {
  const quiz = body.quiz.length
    ? `<section class="mt-10">${heading('quiz')}
        <div data-quiz="${escapeHtml(JSON.stringify(body.quiz))}">
          <p class="text-sm text-gray-400">${body.quiz.length} question${body.quiz.length === 1 ? '' : 's'} (needs JavaScript).</p>
        </div>
      </section>`
    : '';
  return `<h1 class="text-2xl font-bold mb-3">${escapeHtml(d.title)}</h1>
    <p class="note-citation text-sm text-gray-500">${renderInline(d.citation)}</p>
    <p class="text-xs text-gray-400 mt-2">read ${formatReadDate(d.read)}</p>
    <section class="mt-10">${heading("eric's summary")}
      <div class="text-gray-800 leading-relaxed prose prose-gray max-w-none">${renderMarkdown(body.summary)}</div>
    </section>${quiz}`;
}
