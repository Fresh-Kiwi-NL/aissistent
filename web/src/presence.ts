/**
 * Whether someone is really at this screen. A chat that stays open on a computer nobody sits at must not
 * keep an answer from the user's phone.
 */
let last = document.hasFocus() ? Date.now() : 0;
const waiting = new Set<() => void>();
export const present = () => document.visibilityState === 'visible' && Date.now() - last < 45_000;

const mark = () => {
  last = Date.now();
  if (!present()) return;
  for (const action of waiting) action();
  waiting.clear();
};
for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove', 'focus']) addEventListener(type, mark, { capture: true, passive: true });

/** Does it now, or as soon as someone is back. Returns how to call it off. */
export function whenPresent(action: () => void) {
  if (present()) { action(); return () => {}; }
  waiting.add(action);
  return () => { waiting.delete(action); };
}
