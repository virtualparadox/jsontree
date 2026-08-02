import { findJsonFault } from "../.test-build/worker/parse-json.js";
import assert from "node:assert";

/* The scanner exists so that a parse failure names the same line in Chrome,
   Firefox and Safari, none of which word their JSON errors the same way. Its
   one contract: agree with JSON.parse about whether a document is valid, and
   point at the first character that broke it. */

let checked = 0;

function fault(label, text, want) {
  const got = findJsonFault(text);
  assert.strictEqual(got, want, `${label}: expected ${want}, got ${got}`);
  // and the engine must agree that this is in fact broken
  assert.throws(() => JSON.parse(text), `${label}: JSON.parse accepted it`);
  console.log(`  ${label.padEnd(34)} offset ${String(got).padStart(4)}  ${preview(text, got)}`);
  checked++;
}

function valid(label, text) {
  assert.strictEqual(findJsonFault(text), null, `${label}: reported a fault in valid JSON`);
  JSON.parse(text); // throws here if the fixture itself is wrong
  console.log(`  ${label.padEnd(34)} valid`);
  checked++;
}

function preview(text, at) {
  const s = text.slice(Math.max(0, at - 8), at + 8).replace(/\n/g, "\\n");
  return JSON.stringify(s);
}

console.log("faults:");
fault("closing brace where a value goes", '{"a": 1, "b": }', 14);
fault("missing value after a colon", '{\n  "a": 1,\n  "c": {\n    "d": ,\n  }\n}', 30);
fault("truncated object", '{"a": 1', 7);
fault("trailing comma in an array", "[1, 2,]", 6);
fault("trailing comma in an object", '{"a": 1,}', 8);
fault("missing colon", '{"a" 1}', 5);
fault("unquoted key", "{a: 1}", 1);
fault("content after the document", "[1] extra", 4);
fault("unterminated string", '"never closed', 13);
fault("leading zero", '{"a": 01}', 7);
fault("bare minus", "[-]", 2);
fault("truncated escape", '{"a": "x\\u12"}', 12);
fault("raw newline inside a string", '{"a": "line\nbreak"}', 11);
fault("nothing at all", "", 0);
fault("only whitespace", "   \n  ", 6);
fault("two documents", "[1][2]", 3);

console.log("\nvalid:");
valid("object with every kind", '{"a":[1,2,{"b":null}],"c":true,"d":-1.5e+3}');
valid("pretty printed", '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}\n');
valid("empty containers", '{"a":{},"b":[]}');
valid("escapes and unicode", '{"k":"a\\"b\\\\c\\u00e9\\n"}');
valid("scalar root", "42");
valid("string root", '"hello"');
valid("deep nesting", "[".repeat(500) + "]".repeat(500));

// the scanner must not blow the call stack where JSON.parse would not
{
  const deep = "[".repeat(50_000) + "]".repeat(50_000);
  assert.strictEqual(findJsonFault(deep), null, "deep nesting tripped the scanner");
  console.log("  50 000 levels deep                 valid (no stack overflow)");
  checked++;
}

console.log(`\nALL ${checked} JSON FAULT TESTS PASSED`);
