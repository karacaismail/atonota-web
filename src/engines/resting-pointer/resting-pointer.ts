/**
 * Resting pointer. A browser reports a `mousemove` at the old pointer position when the layout
 * under the pointer changes; WebKit does this when a list opens under the pointer.
 * The select list makes the option under that event active, so a keyboard choice changes
 * although nobody touched the mouse (AJA-2654).
 * Rule: after a key press the keyboard leads. A `mousemove` inside a select list is dropped
 * while the pointer stays at the same viewport point. A real move, a wheel turn or a press
 * gives the lead back to the pointer. Clicks are never dropped.
 * The point is `clientX` and `clientY`. Linux WebKit under Playwright reports `screenX` and
 * `screenY` as 0 on every move, so a screen point never changes there (AJA-3577).
 * A resting pointer keeps its viewport point: the list opens without a scroll.
 */
const LIST_SELECTOR = '.ant-select-dropdown';

let refCount = 0;
let detach: (() => void) | null = null;

let lastX: number | null = null;
let lastY: number | null = null;
let keyboardLeads = false;

function onKeyDown(): void {
  keyboardLeads = true;
}

function onPointerIntent(): void {
  keyboardLeads = false;
}

function onMouseMove(event: MouseEvent): void {
  const moved = event.clientX !== lastX || event.clientY !== lastY;
  lastX = event.clientX;
  lastY = event.clientY;
  if (moved) {
    keyboardLeads = false;
    return;
  }
  if (!keyboardLeads) return;
  const target = event.target;
  if (target instanceof Element && target.closest(LIST_SELECTOR)) event.stopPropagation();
}

/** Starts the engine. The returned function stops it. Multiple calls share one listener set. */
export function startRestingPointer(doc: Document = document): () => void {
  refCount += 1;
  if (!detach) {
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('mousemove', onMouseMove, true);
    doc.addEventListener('pointerdown', onPointerIntent, true);
    doc.addEventListener('wheel', onPointerIntent, { capture: true, passive: true });
    detach = () => {
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('mousemove', onMouseMove, true);
      doc.removeEventListener('pointerdown', onPointerIntent, true);
      doc.removeEventListener('wheel', onPointerIntent, { capture: true });
      lastX = null;
      lastY = null;
      keyboardLeads = false;
    };
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    refCount -= 1;
    if (refCount <= 0 && detach) {
      detach();
      detach = null;
      refCount = 0;
    }
  };
}
