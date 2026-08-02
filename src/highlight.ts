/**
 * Marking search hits inside a row's text.
 *
 * A marker is built once per query rather than once per string: the tree
 * repaints on every scroll frame, so this runs a few hundred times a frame and
 * a regular expression compiled per call would show up.
 */
import { esc } from "./dom";

/**
 * Hits marked in one string.
 *
 * A row is one line. Past a couple of hundred marks in a single line the
 * highlighting has stopped being information and the string building has
 * started to cost real time.
 */
const MAX_MARKS = 200;

export interface MarkOptions {
  regex: boolean;
  caseSens: boolean;
}

/**
 * Escapes a string, wrapping whatever the query matches in `<span class="mk">`.
 *
 * `on` carries the scope: a value is never highlighted while the search is
 * looking at keys only, and the other way round.
 */
export type Marker = (s: string, on: boolean) => string;

/**
 * Finds the query inside `s`, as [start, end) pairs over the raw text.
 *
 * Exported for its own sake: this is the part with the edge cases in it, and a
 * zero-width regular expression match here is an infinite loop rather than a
 * wrong answer.
 */
export function ranges(
  s: string,
  term: string,
  re: RegExp | null,
  opts: MarkOptions,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (opts.regex) {
    if (!re) return out;
    re.lastIndex = 0;
    for (let m = re.exec(s); m; m = re.exec(s)) {
      if (m[0].length === 0) {
        re.lastIndex++; // a zero-width match would spin here for ever
        continue;
      }
      out.push([m.index, m.index + m[0].length]);
      if (out.length >= MAX_MARKS) break;
    }
    return out;
  }
  const hay = opts.caseSens ? s : s.toLowerCase();
  const needle = opts.caseSens ? term : term.toLowerCase();
  if (!needle) return out;
  for (let i = 0; ;) {
    const p = hay.indexOf(needle, i);
    if (p < 0) break;
    out.push([p, p + needle.length]);
    i = p + needle.length;
    if (out.length >= MAX_MARKS) break;
  }
  return out;
}

/**
 * A marker for one query.
 *
 * Matching happens on the raw text and the escaping comes after, so searching
 * for `<` or `&` highlights what it should. An earlier version searched the
 * already-escaped HTML and had to step around tag boundaries to avoid marking
 * its own markup.
 *
 * An invalid regular expression marks nothing rather than throwing: the worker
 * is the one that reports a bad pattern, and it turns the field red while you
 * are still typing it.
 */
export function marker(term: string, opts: MarkOptions): Marker {
  let re: RegExp | null = null;
  if (term && opts.regex) {
    try {
      re = new RegExp(term, opts.caseSens ? "g" : "gi");
    } catch {
      re = null;
    }
  }
  return (s: string, on: boolean): string => {
    if (!on || !term) return esc(s);
    const found = ranges(s, term, re, opts);
    if (!found.length) return esc(s);
    let out = "";
    let i = 0;
    for (const [a, b] of found) {
      out += esc(s.slice(i, a)) + `<span class="mk">${esc(s.slice(a, b))}</span>`;
      i = b;
    }
    return out + esc(s.slice(i));
  };
}

/** Marks nothing, for when there is no query. */
export const plainMarker: Marker = (s) => esc(s);
