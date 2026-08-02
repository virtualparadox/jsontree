import { parseJson, parseNdjson, looksLikeNdjson } from "../.test-build/worker/parse-json.js";
import assert from "node:assert";

const nasty = 'q"uo,te \\\\ back\\\\slash {brace} [brack] \u00e9\u0151\u016b \\n newline "";,';
function bigArray(n) {
  const a = [];
  for (let i = 0; i < n; i++)
    a.push({
      i,
      s: nasty + i,
      arr: [1, 2, [3, { deep: null }]],
      t: i % 2 === 0,
      f: 1.5e-7,
      pad: "x".repeat(200),
    });
  return a;
}
function bigObject(n) {
  const o = {};
  for (let i = 0; i < n; i++)
    o["key," + i + '"weird{'] = { i, s: nasty, nested: { a: [i, i + 1] } };
  return o;
}

function check(label, value) {
  const text = JSON.stringify(value);
  let pcts = [];
  const r = parseJson(text, (p) => pcts.push(p));
  assert.deepStrictEqual(r.value, value, label + " mismatch");
  console.log(
    label.padEnd(26),
    (text.length / 1048576).toFixed(1) + " MB",
    "chunked=" + r.chunked,
    "progress ticks=" + pcts.length,
  );
}

check("array 20k objects", bigArray(20000));
check("object 20k keys", bigObject(20000));
check(
  "array of scalars",
  Array.from({ length: 300000 }, (_, i) => (i % 3 ? i : 's,"{}[]' + i)),
);
check("small object", { a: 1, b: [1, 2, 3] });
check("empty array", []);
check("scalar root", 42);
check("string root", "hello");
check("deep nest", { a: { b: { c: { d: [[[[1]]]] } } } });

// unicode surrogate pairs + escapes spanning chunk edges
const emoji = Array.from({ length: 60000 }, (_, i) => ({ e: "\u{1F600}\u{1F680}".repeat(20) + i }));
check("emoji heavy", emoji);

// ndjson
const nd = ['{"a":1}', '{"a":2}', '{"a":3}', '{"a":4}'].join("\n");
assert.ok(looksLikeNdjson(nd + "\n" + nd));
assert.deepStrictEqual(
  parseNdjson(nd, () => {}),
  [{ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }],
);
console.log("ndjson".padEnd(26), "ok");

// malformed must still throw
let threw = false;
try {
  parseJson('{"a":1,,}', () => {});
} catch {
  threw = true;
}
assert.ok(threw, "malformed json should throw");
console.log("malformed throws".padEnd(26), "ok");
console.log("\nALL JSON TESTS PASSED");
