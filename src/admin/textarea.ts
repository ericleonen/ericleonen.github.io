// Grows a textarea to fit its text, without the page jumping.
//
// The usual trick (height: auto, then height = scrollHeight) collapses the
// textarea for a moment on every keystroke; the page gets shorter, and some
// browsers re-scroll to keep the caret in view, so the page jumps while you
// type. Instead, use CSS field-sizing where the browser has it, and otherwise
// measure a hidden copy, so the real textarea never shrinks to measure.
export function autoGrow(ta: HTMLTextAreaElement) {
  if (CSS.supports('field-sizing', 'content')) {
    ta.style.setProperty('field-sizing', 'content');
    return;
  }
  const fit = () => {
    const ghost = ta.cloneNode() as HTMLTextAreaElement;
    ghost.value = ta.value;
    Object.assign(ghost.style, {
      position: 'absolute', visibility: 'hidden', pointerEvents: 'none',
      left: '-9999px', top: '0', width: `${ta.offsetWidth}px`, height: 'auto',
    });
    ghost.rows = 1;
    ghost.tabIndex = -1;
    ghost.removeAttribute('id');
    ghost.removeAttribute('name');
    document.body.append(ghost);
    const height = `${ghost.scrollHeight + 2}px`;
    ghost.remove();
    if (ta.style.height !== height) ta.style.height = height;
  };
  ta.addEventListener('input', fit);
  requestAnimationFrame(fit);
}
