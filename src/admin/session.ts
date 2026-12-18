// sessionStorage keys shared by the always-loaded shortcut listener and the
// lazily-loaded editor. sessionStorage dies with the tab, so closing the tab
// locks the editor again.
export const TOKEN_KEY = 'admin-editor:token';
/** Set before a reload the editor triggers itself; reopens the editor after it. */
export const RESUME_KEY = 'admin-editor:resume';
