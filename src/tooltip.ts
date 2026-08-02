/**
 * One tooltip element, moved to whatever carries `data-tip`.
 *
 * Hover and keyboard focus only. A touch screen has neither, and a tooltip you
 * have to tap is a dialog that has not admitted it yet, so there it simply
 * never appears. Every element with a data-tip also carries a real label, so
 * nothing is said only by the tooltip.
 *
 * Drawn here rather than by the browser because the native one is slow to
 * appear, cannot be styled, and was for a while the only explanation of the
 * four smallest buttons on the page. The ? beside the search field is the long
 * form of the same thing.
 */
import { $ } from "./dom";

/** Long enough not to flash at a passing cursor, short enough to feel asked for. */
const DELAY_MS = 380;
/** Keeps the tip off the very edge of the window. */
const MARGIN = 8;
/** Between the control and its tip. */
const GAP = 7;

let tipEl: HTMLElement | null = null;
let timer = 0;
let showing: HTMLElement | null = null;

export function hideTip(): void {
  if (timer) {
    clearTimeout(timer);
    timer = 0;
  }
  if (!showing || !tipEl) return;
  showing = null;
  tipEl.classList.remove("on");
  tipEl.hidden = true;
}

function showTip(el: HTMLElement): void {
  const text = el.dataset.tip;
  if (!text || !tipEl) return;
  showing = el;
  tipEl.textContent = text;
  // unhidden before measuring: a display:none element has no size to place by
  tipEl.hidden = false;
  const at = el.getBoundingClientRect();
  const box = tipEl.getBoundingClientRect();
  const left = Math.min(
    Math.max(MARGIN, at.left + at.width / 2 - box.width / 2),
    window.innerWidth - box.width - MARGIN,
  );
  const below = at.bottom + GAP;
  const top = below + box.height > window.innerHeight - MARGIN ? at.top - box.height - GAP : below;
  tipEl.style.left = `${Math.round(left)}px`;
  tipEl.style.top = `${Math.round(top)}px`;
  tipEl.classList.add("on");
}

/**
 * Wires the tooltip to the whole document.
 *
 * `scroller` is the tree's own scrolling element: it does not fire the window's
 * scroll event, so a tip pinned to a toolbar button would otherwise sit there
 * while the thing under it moved.
 */
export function initTooltips(scroller: HTMLElement): void {
  tipEl = $("tip");
  const canHover = matchMedia("(hover: hover)");

  document.addEventListener("pointerover", (e) => {
    if (!canHover.matches) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-tip]");
    if (!el || el === showing) return;
    hideTip();
    timer = window.setTimeout(() => showTip(el), DELAY_MS);
  });
  document.addEventListener("pointerout", hideTip);
  // Focus shows it at once: someone arriving by keyboard has no way to hover,
  // and waiting out a hover delay they cannot see is just a pause.
  document.addEventListener("focusin", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-tip]");
    hideTip();
    if (el) showTip(el);
  });
  document.addEventListener("focusout", hideTip);
  // Once you have pressed the button you know what it does.
  document.addEventListener("click", hideTip, true);
  scroller.addEventListener("scroll", hideTip, { passive: true });
}
