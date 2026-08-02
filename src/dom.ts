/**
 * The small things every other module needs.
 *
 * Nothing here touches the document at import time, on purpose: these are the
 * functions the unit tests reach for, and a module that reads the DOM as it
 * loads cannot be imported by a test runner that has no DOM.
 */

/** By id, typed, because every element here is one this page owns. */
export const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

/**
 * HTML-escapes text on its way into innerHTML.
 *
 * The tree is drawn by building strings rather than nodes, which is what makes
 * a 40 000 row scroll smooth, and this is the price of that: every piece of
 * document text goes through here first. Single quotes are not escaped because
 * no attribute in the row markup is single quoted.
 */
export const esc = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Thousands separators, always English: these are figures, not prose. */
export const nf = (n: number): string => n.toLocaleString("en-US");

/** "1 branch", "2 branches". Small thing, and it is on screen either way. */
export const plural = (n: number, one: string, many = one + "es"): string =>
  `${nf(n)} ${n === 1 ? one : many}`;

export const fmtBytes = (b: number): string =>
  b < 1024
    ? `${b} B`
    : b < 1048576
      ? `${(b / 1024).toFixed(1)} KB`
      : b < 1073741824
        ? `${(b / 1048576).toFixed(1)} MB`
        : `${(b / 1073741824).toFixed(2)} GB`;

export const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

let toastTimer = 0;

/** A line at the bottom of the screen that goes away on its own. */
export function toast(msg: string, ms = 2200): void {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("on"), ms);
}

/** Clipboard write for text we already have in hand. */
export function copy(text: string): void {
  navigator.clipboard.writeText(text).then(
    () => toast("Copied to clipboard"),
    () => toast("Could not copy"),
  );
}
