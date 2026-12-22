Eric Leonen's README here

## Adding origami to the gallery

Two files, same name — that's the whole process:

1. Put the photo in `public/origami/` — e.g. `public/origami/lang-scorpion.webp`
   (`.webp`, `.jpg`, `.png`, and `.gif` all work).
2. Put the caption in `src/content/origami/` with the **same** filename —
   `src/content/origami/lang-scorpion.md`:

   ```markdown
   ---
   title: "Scorpion Varileg"
   date: 2026-08-14
   designer: "Robert Lang"
   designerUrl: "https://langorigami.com"
   paper: "40 cm double tissue"
   ---

   The **hardest** part was the *sink fold* in the tail.
   ```

Only `title` is required. `designer` and `paper` render as a credit line under
the title; `date` both displays and sorts (dated models come first, newest
first, ahead of undated ones).

The photo is matched to the caption by filename, so there's nothing else to wire
up. The body is regular markdown — inline links, bold, italics all render.

`src/content/origami/_template.md` is a copy-paste starting point; anything
starting with `_` is ignored by the site. Models are shown newest `date` first.

## eric's notes

Each paper is one file, `src/content/notes/<slug>.md` (the slug is the URL:
`/notes/<slug>`). Copy `src/content/notes/_template.md` (files starting with
`_` are ignored), or add notes from the admin editor:

```md
---
title: "Minimum Wages and Employment"
authors: "Card & Krueger (1994)"   # the preview line in the list
citation: >-
  Card, D., & Krueger, A. B. (1994). Minimum wages and employment: ...
  *The American Economic Review*, *84*(4), 772–793.
read: 2026-12-20                   # when you read it; the list is newest first
---

Your summary, in markdown (shown as "eric's summary").

## Quiz

### Which state raised its minimum wage in 1992?
- [ ] Pennsylvania
- [x] New Jersey

> Optional explanation, shown after answering.
```

Everything before `## Quiz` is the summary. Each `###` heading under it is one
multiple-choice question: its `- [ ]` / `- [x]` lines are the choices (two or
more, exactly one `[x]`), and `> ` lines are the explanation. The quiz shows
one question at a time and a score at the end. A malformed quiz fails the
build with the line number (the admin editor shows the same message as you type).

## Editing the home page

Everything on the home page comes from `src/content/home.md`'s frontmatter: the
name, links, emails, the "works in progress" list (`workingOn`: one markdown
block, a `- ` bullet per item), and the "outside of academics"
sentence (`outsideOfAcademics` — each entry is one comma-separated clause with an
emoji and a link; the sentence re-punctuates itself when you add or reorder them).

### In the browser (admin editor)

Press **Ctrl+Shift+Alt+E** on the home, work, CV or notes pages, enter the admin password, and the
page switches to an orange "admin editor mode". Click any outlined text to edit
its raw markdown in place (Enter or click away to finish, Esc to cancel), then
**save** (or Ctrl/⌘+S). All your edits go into one commit on `master` (to
`src/content/home.md`, or each entry's file in `src/content/work/`), which
redeploys the site.

On the work page, clicking an entry opens its whole `.md` file (title, type,
date, links and description); it's checked as you go, and saving is blocked
until the frontmatter is valid. Hover between entries for **+ add**, use
**delete** / **restore** on an entry, and **+ image** / **×** for its images
(the caption you give an upload becomes its file name in `public/work/<entry>/`).
Entries sort by date, so a new one gets a date that places it where you clicked.

On the CV page (`src/content/cv.json`), each part (contact line, interests,
skills, and every education / research / award / teaching entry) opens as a
small block of YAML, checked as you type. List entries have **↑ ↓** to reorder
and **delete**, and **+ add** appears between them. Saving rewrites `cv.json`
in its usual format, so `npm run build:cv` (the PDF) still reads it.

On **eric's notes** (`/notes`), the intro text is editable (it's saved to
`src/content/notes.md`), **+ add note** opens a new note's whole file
from a template (see below), with its URL slug filled in from the title until
you type your own; saving one new note takes you to its page. Each note in the
list has **delete** / **restore**. On a note's own page, click it to edit the
whole file, previewed exactly as published (the quiz stays playable; clicks on
it don't open the editor), and change its slug in the box above it; saving
then moves the file and takes you to the new URL.

To keep the page, the repo and the live site in step, the editor only unlocks
when the page you're looking at was built from the newest commit. After a save
it locks until that commit is live (it polls `/build.json`), then reloads onto
the fresh build. One pending edit at a time, always against what's live.

One-time setup (and again whenever the token expires):

1. Create a fine-grained token at <https://github.com/settings/personal-access-tokens/new>
   with access to **only this repo**, **Contents: Read and write**, optionally
   **Actions: Read-only** (so the editor can tell you a deploy failed), and an
   expiration date.
2. Run `npm run admin:setup`, paste the token and choose a password of 16+
   characters (a few random words). It writes `src/admin/credentials.json`.
3. Commit that file and push to `master`.

The token in `credentials.json` is encrypted with your password, but the file is
public, so anyone can try guessing the password offline. A long passphrase
matters, and if the token ever leaks it can only edit this repo; revoke it on
GitHub and re-run setup.

Elements become editable with `data-edit="<frontmatter key.path>"` (`body` for
the markdown body) inside an element with `data-edit-file="<path of the .md>"`;
see `src/pages/index.astro`, `src/components/WorkCard.astro` and
`src/admin/editor.ts`.
