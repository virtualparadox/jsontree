import { parseJson } from "../.test-build/worker/parse-json.js";
import assert from "node:assert";

const OPTS = { chunkBytes: 1000, directLimit: 2000 }; // force heavy chunking
const nasty = 'q"uo,te \\\\ back\\\\slash {brace} [brack] \u00e9\u0151\u016b "";,]}';

function check(label, value) {
  const text = JSON.stringify(value);
  const pcts = [];
  const r = parseJson(text, (p) => pcts.push(p), OPTS);
  assert.deepStrictEqual(r.value, value, label + " MISMATCH");
  console.log(
    label.padEnd(30),
    (text.length / 1024).toFixed(1) + " KB",
    "chunked=" + r.chunked,
    "ticks=" + pcts.length,
  );
}

check(
  "array of objects",
  Array.from({ length: 500 }, (_, i) => ({
    i,
    s: nasty + i,
    a: [1, [2, [3]]],
    n: null,
    b: i % 2 === 0,
  })),
);
check(
  "object many keys",
  Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['k,"{' + i, { i, s: nasty }])),
);
check(
  "array of strings",
  Array.from({ length: 800 }, (_, i) => nasty + i),
);
check(
  "array of numbers",
  Array.from({ length: 2000 }, (_, i) => i * 1.000001),
);
check(
  "nested arrays",
  Array.from({ length: 300 }, (_, i) => [i, [i, [i, [i]]]]),
);
check(
  "mixed nulls/bools",
  Array.from({ length: 900 }, (_, i) => (i % 3 === 0 ? null : i % 3 === 1 ? true : "x,y{z}" + i)),
);
check(
  "emoji + escapes",
  Array.from({ length: 400 }, (_, i) => ({ e: '\u{1F600}\\"\t\n' + i })),
);
check("single big element", [{ pad: "a,b{c}".repeat(2000) }]);
check(
  "whitespace pretty",
  JSON.parse(JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ i })))),
);

// pretty-printed source (whitespace between members)
{
  const val = Array.from({ length: 400 }, (_, i) => ({ i, s: "a,b" + i }));
  const text = JSON.stringify(val, null, 2);
  const r = parseJson(text, () => {}, OPTS);
  assert.deepStrictEqual(r.value, val, "pretty-printed MISMATCH");
  console.log(
    "pretty printed source".padEnd(30),
    (text.length / 1024).toFixed(1) + " KB",
    "chunked=" + r.chunked,
  );
}
// leading BOM + whitespace
{
  const val = Array.from({ length: 400 }, (_, i) => i);
  const text = "\uFEFF\n  " + JSON.stringify(val);
  const r = parseJson(text, () => {}, OPTS);
  assert.deepStrictEqual(r.value, val, "BOM MISMATCH");
  console.log("BOM + whitespace".padEnd(30), "ok chunked=" + r.chunked);
}
// malformed still throws, via fallback
{
  let threw = false;
  try {
    parseJson("[" + Array.from({ length: 500 }, (_, i) => i).join(",") + ",]", () => {}, OPTS);
  } catch {
    threw = true;
  }
  assert.ok(threw);
  console.log("malformed throws".padEnd(30), "ok");
}

/* The chunked scanner stops at the bracket that closes the root. Everything
   below is about what may follow it, these used to parse "successfully" and
   silently drop whatever came after, which turns a corrupt file into a tree
   that looks complete. */
const big = JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ i, s: "a,b" + i })));

function rejects(label, text) {
  let threw = false;
  try {
    parseJson(text, () => {}, OPTS);
  } catch {
    threw = true;
  }
  assert.ok(threw, label + " SHOULD THROW");
  console.log(label.padEnd(30), "ok");
}
rejects("trailing garbage", big + ",[1,2,3]");
rejects("two documents", big + " " + JSON.stringify([1, 2, 3]));
rejects("unterminated root", big.slice(0, -1));
rejects("wrong closing bracket", "{" + big.slice(1, -1) + "]");

// whitespace after the root is legal and must still parse
{
  const val = Array.from({ length: 400 }, (_, i) => ({ i }));
  const text = JSON.stringify(val) + "\n\n  \t";
  const r = parseJson(text, () => {}, OPTS);
  assert.deepStrictEqual(r.value, val, "trailing whitespace MISMATCH");
  console.log("trailing whitespace".padEnd(30), "ok chunked=" + r.chunked);
}
console.log("\nALL CHUNKED TESTS PASSED");
