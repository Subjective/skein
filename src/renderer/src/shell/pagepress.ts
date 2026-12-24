// An embedded page (a <webview>, or dev:web's <iframe>) takes every mouse event over it, even in the middle of a
// drag that began in Skein: the popup or edge being dragged stopped at the page, and never heard the button go up.
// So from any press in the window until it is let go, the pages let the mouse through. This covers every drag at once:
// popups, tabs, sidebar rows, selections. (A press inside a page never reaches the window, so its own drags still work.)
let held: HTMLElement[] = [];

function letGo() {
  for (const el of held) el.style.pointerEvents = '';
  held = [];
}

/** Watch the window's presses, until the returned function is called. */
export function holdPagesWhilePressed(): () => void {
  // set on the pages alone: a class on body would restyle the whole window at every click
  const down = () => { letGo(); held = [...document.querySelectorAll<HTMLElement>('webview, iframe')]; for (const el of held) el.style.pointerEvents = 'none'; };
  // a release can be missed (the window lost the mouse): the next move with no button down tells
  const move = (e: PointerEvent) => { if (held.length && !e.buttons) letGo(); };
  addEventListener('pointerdown', down, true); addEventListener('pointermove', move, true);
  addEventListener('pointerup', letGo, true); addEventListener('pointercancel', letGo, true);
  return () => {
    removeEventListener('pointerdown', down, true); removeEventListener('pointermove', move, true);
    removeEventListener('pointerup', letGo, true); removeEventListener('pointercancel', letGo, true);
    letGo();
  };
}
