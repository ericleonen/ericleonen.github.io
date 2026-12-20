// The contract between the editor core (editor.ts) and the parts that make a
// page editable: fields.ts (data-edit text fields) and work.ts (work entries).
import type { FileChange } from './github';

export interface EditorContext {
  token: string;
  /** The commit this page was built from; edits are read from and committed on top of it. */
  base: string;
  /** False while the editor is checking, saving or waiting for a deploy. */
  canEdit(): boolean;
  /** Call after any change so the banner (change count, save button) updates. */
  changed(): void;
}

export interface EditorPlugin {
  /** Reads the sources as of ctx.base and binds them to the page. Called again after a save on the dev server. */
  load(ctx: EditorContext): Promise<void>;
  /** Ends any in-progress edit, keeping what was typed. */
  finishPending(): void;
  changeCount(): number;
  /** A reason saving is blocked right now (e.g. invalid frontmatter), or null. */
  problem(): string | null;
  /**
   * The files to commit, plus short descriptions for the commit message, and
   * optionally the page to land on once deployed (e.g. a new or renamed note).
   */
  changes(): Promise<{ files: FileChange[]; summary: string[]; redirect?: string }>;
  /** The changes were committed: they're the new baseline. */
  markSaved(): void;
  /** Throws away every unsaved change. */
  discard(): void;
  /** Leaves edit mode, restoring the page's normal look. */
  teardown(): void;
}
