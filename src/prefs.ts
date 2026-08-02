/**
 * What the viewer remembers about you, which is as little as it can manage.
 *
 * Font size and indent are the two things people re-set on every visit, so they
 * live in localStorage: no account, no backend, and it survives a reload
 * without a round trip. Theme and the search modes ride along in the same
 * record. Nothing about the files you opened is in here, and the privacy page
 * prints the whole record so you can see that for yourself.
 */
import { clamp } from "./dom";

/**
 * The key keeps the project's first name deliberately.
 *
 * Renaming it would silently reset the font size, indent and theme for
 * everyone who has ever used the site, which is a real cost in exchange for
 * tidiness nobody can see.
 */
const PREFS_KEY = "treeviewer.prefs.v1";

export const FONT_MIN = 9;
export const FONT_MAX = 22;
export const IND_MIN = 4;
export const IND_MAX = 48;
export const IND_STEP = 2;

export interface Prefs {
  font: number;
  indent: number;
  /** null means "follow the operating system". */
  theme: "light" | "dark" | null;
  /** Search scope and mode. Remembered because they are modes, not input. */
  sKeys: boolean;
  sValues: boolean;
  sRegex: boolean;
  sCase: boolean;
}

export const DEFAULTS: Prefs = {
  font: 13,
  indent: 16,
  theme: null,
  sKeys: true,
  sValues: true,
  sRegex: false,
  sCase: false,
};

/**
 * Turns whatever was in storage into a usable record.
 *
 * Separate from the storage call so it can be tested without one, and because
 * this is the part with the judgement in it: the stored value is data from
 * outside the program, and an old or hand-edited record should degrade to
 * something sensible rather than to a viewer that draws nothing.
 */
export function normalise(raw: unknown): Prefs {
  if (!raw || typeof raw !== "object") return { ...DEFAULTS };
  const p = raw as Partial<Prefs>;
  const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : d);
  const keys = bool(p.sKeys, DEFAULTS.sKeys);
  const values = bool(p.sValues, DEFAULTS.sValues);
  return {
    font: clamp(Math.round(Number(p.font) || DEFAULTS.font), FONT_MIN, FONT_MAX),
    indent: clamp(Math.round(Number(p.indent) || DEFAULTS.indent), IND_MIN, IND_MAX),
    theme: p.theme === "light" || p.theme === "dark" ? p.theme : null,
    // a stored pair of falses would leave the search matching nothing at all
    sKeys: keys || !values,
    sValues: values || !keys,
    sRegex: bool(p.sRegex, DEFAULTS.sRegex),
    sCase: bool(p.sCase, DEFAULTS.sCase),
  };
}

function load(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? normalise(JSON.parse(raw)) : { ...DEFAULTS };
  } catch {
    // Private mode, disabled storage, corrupt JSON, or no localStorage at all
    // because this module is being imported by a test runner: defaults are fine.
    return { ...DEFAULTS };
  }
}

export function save(): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Not being able to remember a font size is not worth telling anyone about.
  }
}

/** The one live record. Mutated in place by the steppers and the toggles. */
export const prefs: Prefs = load();
