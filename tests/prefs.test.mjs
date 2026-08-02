/**
 * Reading the stored preferences back.
 *
 * The record in localStorage is data from outside the program: it can be old,
 * hand-edited, or written by a version of this page that no longer exists. The
 * only requirement is that whatever comes back leaves the viewer usable, which
 * is a set of small judgements worth pinning down.
 */
import { DEFAULTS, FONT_MAX, FONT_MIN, IND_MAX, IND_MIN, normalise } from "../.test-build/prefs.js";

let failed = 0;
let ran = 0;
function ok(name, cond, extra = "") {
  ran++;
  if (cond) return;
  failed++;
  console.error(`  FAIL  ${name}${extra ? "\n        " + extra : ""}`);
}
const eq = (name, a, b) =>
  ok(name, a === b, `got ${JSON.stringify(a)}\n        want ${JSON.stringify(b)}`);

console.log("prefs");

// --------------------------------------------------------------- the nothings
for (const [what, input] of [
  ["null", null],
  ["undefined", undefined],
  ["a string", "13"],
  ["a number", 13],
  ["an empty object", {}],
]) {
  ok(`${what} gives the defaults`, JSON.stringify(normalise(input)) === JSON.stringify(DEFAULTS));
}

// ------------------------------------------------------------------- clamping
eq("a font size below the floor comes up", normalise({ font: 2 }).font, FONT_MIN);
eq("a font size above the ceiling comes down", normalise({ font: 900 }).font, FONT_MAX);
eq("an indent below the floor comes up", normalise({ indent: 0 }).indent, DEFAULTS.indent);
eq("a negative indent comes up", normalise({ indent: -40 }).indent, IND_MIN);
eq("an indent above the ceiling comes down", normalise({ indent: 4000 }).indent, IND_MAX);
eq("a fractional font size is rounded", normalise({ font: 14.6 }).font, 15);
eq("a font size that is not a number falls back", normalise({ font: "big" }).font, DEFAULTS.font);
eq(
  "a font size of zero falls back rather than clamping",
  normalise({ font: 0 }).font,
  DEFAULTS.font,
);

// --------------------------------------------------------------------- theme
eq("a stored light theme is kept", normalise({ theme: "light" }).theme, "light");
eq("a stored dark theme is kept", normalise({ theme: "dark" }).theme, "dark");
eq("anything else means follow the system", normalise({ theme: "purple" }).theme, null);
eq("and so does a missing one", normalise({}).theme, null);

// ------------------------------------------------------------- search scope
{
  // The one rule with teeth: both scopes off would leave the search matching
  // nothing at all, with no way to tell from the screen why.
  const both = normalise({ sKeys: false, sValues: false });
  ok("both scopes off is not allowed", both.sKeys || both.sValues, JSON.stringify(both));

  const keysOnly = normalise({ sKeys: true, sValues: false });
  ok("keys only is allowed", keysOnly.sKeys && !keysOnly.sValues);
  const valuesOnly = normalise({ sKeys: false, sValues: true });
  ok("values only is allowed", !valuesOnly.sKeys && valuesOnly.sValues);

  const junk = normalise({ sKeys: "yes", sValues: 1 });
  ok("non-booleans fall back to on", junk.sKeys && junk.sValues);
}

eq("regex mode is remembered", normalise({ sRegex: true }).sRegex, true);
eq("case sensitivity is remembered", normalise({ sCase: true }).sCase, true);

// ------------------------------------------------------------------ isolation
{
  const a = normalise(null);
  a.font = 21;
  eq("each call gets its own record", normalise(null).font, DEFAULTS.font);
}

console.log(`\n${ran - failed}/${ran} passed`);
if (failed) process.exit(1);
