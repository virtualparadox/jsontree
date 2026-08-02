/**
 * The row renderer, without a browser.
 *
 * This is the one part of the interface that is a pure function: a RowDTO and
 * a context go in, a string of HTML comes out. It is also the part where a
 * mistake is an escaping bug rather than a wrong pixel, which is exactly the
 * kind of thing a browser test is bad at catching and this is good at.
 */
import {
  ancestorHTML,
  elidedHTML,
  hitGroupHTML,
  ledgerHTML,
  placeholder,
  previewHTML,
  rowHTML,
} from "../.test-build/rows.js";
import { marker, plainMarker, ranges } from "../.test-build/highlight.js";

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

const ctx = (over = {}) => ({
  indent: 16,
  rowH: 24,
  sel: -1,
  pointerGone: false,
  mark: plainMarker,
  keys: true,
  values: true,
  ...over,
});

const row = (over = {}) => ({
  id: 7,
  d: 1,
  k: "name",
  ki: false,
  t: "string",
  n: 0,
  x: false,
  v: '"pete"',
  cut: false,
  hit: false,
  len: 4,
  ...over,
});

console.log("rows");

// ------------------------------------------------------------------ escaping
{
  const html = rowHTML(row({ k: '<script>a&b"', v: '"<img src=x>"' }), 0, ctx());
  ok("key is escaped", !html.includes("<script>"), html.slice(0, 120));
  ok("key entities", html.includes("&lt;script&gt;a&amp;b&quot;"));
  ok("value is escaped", !html.includes("<img src=x>"));
  ok("value entities", html.includes("&lt;img src=x&gt;"));
}

// ----------------------------------------------------------------- structure
{
  const html = rowHTML(row(), 3, ctx());
  ok("carries its index", html.includes('data-i="3"'));
  ok("carries its node id", html.includes('data-id="7"'));
  ok("positioned by index", html.includes("top:72px"));
  ok("indented by depth", html.includes("padding-left:24px"));
  ok("guide width matches the indent", html.includes("--pad:16px"));
  ok("is a tree item", html.includes('role="treeitem"'));
  ok("level is one-based", html.includes('aria-level="2"'));
  ok("a leaf has no expanded state", !html.includes("aria-expanded"));
  ok("a leaf has no caret", html.includes("tw leaf"));
}

{
  const open = rowHTML(row({ t: "object", n: 3, x: true, v: "" }), 0, ctx());
  ok("an open container says so", open.includes('aria-expanded="true"'));
  ok("an open container has an open caret", open.includes("tw open"));
  ok("an open container prints no preview", !open.includes('class="m"'));
}

// ------------------------------------------------------------------- ledgers
eq(
  "string ledger counts characters",
  ledgerHTML(row({ len: 5000 })),
  '<span class="ty">string 5,000</span>',
);
eq(
  "container ledger counts children",
  ledgerHTML(row({ t: "array", n: 40000 })),
  '<span class="ty">array 40,000</span>',
);
eq(
  "scalar ledger is just the type",
  ledgerHTML(row({ t: "bool", v: "true" })),
  '<span class="ty">boolean</span>',
);
eq(
  "null is a type, not a count",
  ledgerHTML(row({ t: "null", v: "null" })),
  '<span class="ty">null</span>',
);

// ------------------------------------------------------------------ previews
{
  const pv = previewHTML(
    row({
      t: "object",
      n: 9,
      pv: [
        { t: "key", s: "id" },
        { t: "key", s: "name" },
      ],
      pvMore: true,
    }),
    ctx(),
  );
  ok(
    "preview is braced",
    pv.startsWith('<span class="m">{ </span>') && pv.endsWith('<span class="m"> }</span>'),
  );
  ok("preview says there is more", pv.includes(", …"));
  const empty = previewHTML(row({ t: "array", n: 0, pv: [] }), ctx());
  eq("an empty container is a pair of brackets", empty, '<span class="m">[ ]</span>');
}

// ------------------------------------------------------------- shared views
{
  const sealed = rowHTML(
    row({ t: "object", n: 400, sl: true, v: "", pv: [{ t: "key", s: "id" }] }),
    0,
    ctx(),
  );
  ok("a sealed branch is tagged", sealed.includes('class="sealTag">not shared<'));
  ok("a sealed branch has its own caret", sealed.includes("tw sealed"));
  ok("a sealed branch still counts what is behind it", sealed.includes("object 400"));

  const pointed = rowHTML(row({ pt: true }), 0, ctx());
  ok("a pointed row is marked", pointed.includes(" pointed"));
  ok("a pointed row says look here", pointed.includes("look here"));
  const dismissed = rowHTML(row({ pt: true }), 0, ctx({ pointerGone: true }));
  ok(
    "a dismissed pointer leaves nothing behind",
    !dismissed.includes("look here") && !dismissed.includes(" pointed"),
  );
}

// ---------------------------------------------------------------- selection
ok("the selected row is marked", rowHTML(row(), 5, ctx({ sel: 5 })).includes('class="row sel"'));
ok("other rows are not", !rowHTML(row(), 4, ctx({ sel: 5 })).includes(" sel"));
ok("a hit row is marked", rowHTML(row({ hit: true }), 0, ctx()).includes("hitrow"));

// ------------------------------------------------------------------- the rest
eq(
  "placeholders hold the row's place",
  placeholder(2, 24),
  '<div class="row ph" style="top:48px;padding-left:24px">···</div>',
);
ok("elision counts what it folded", elidedHTML(1234).includes("1,234 more levels"));
ok("a hit group escapes its pattern", hitGroupHTML("$.a<b>", 3, 0).includes("&lt;b&gt;"));
ok(
  "an ancestor line links back to its row",
  ancestorHTML(row(), 12, true, ctx()).includes('data-at="12"'),
);
ok(
  "the nearest ancestor is marked",
  ancestorHTML(row(), 12, true, ctx()).includes('data-near="1"'),
);

console.log("highlight");

// ------------------------------------------------------------------ marking
{
  const m = marker("na", { regex: false, caseSens: false });
  eq(
    "plain match is wrapped",
    m("banana", true),
    'ba<span class="mk">na</span><span class="mk">na</span>',
  );
  eq("scope off means no marks", m("banana", false), "banana");
  eq(
    "case insensitive by default",
    m("BANANA", true),
    'BA<span class="mk">NA</span><span class="mk">NA</span>',
  );

  const cs = marker("na", { regex: false, caseSens: true });
  eq("case sensitive when asked", cs("BANANA", true), "BANANA");
}
{
  // the reason matching happens before escaping rather than after
  const m = marker("<b>", { regex: false, caseSens: false });
  eq(
    "marks markup characters without eating its own",
    m("a<b>c", true),
    'a<span class="mk">&lt;b&gt;</span>c',
  );
}
{
  const re = marker("^u\\d+", { regex: true, caseSens: false });
  eq("regular expressions match", re("u42", true), '<span class="mk">u42</span>');
  const bad = marker("([", { regex: true, caseSens: false });
  eq("an unfinished pattern marks nothing", bad("([a", true), "([a");
}
{
  // a zero-width match used to spin here for ever
  const found = ranges("abc", "x*", new RegExp("x*", "g"), { regex: true, caseSens: false });
  eq("zero width matches do not hang", found.length, 0);
  const many = ranges("a".repeat(500), "a", null, { regex: false, caseSens: false });
  eq("marks per line are capped", many.length, 200);
}

console.log(`\n${ran - failed}/${ran} passed`);
if (failed) process.exit(1);
