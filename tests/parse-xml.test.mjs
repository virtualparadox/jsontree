import { parseXml, XmlError } from "../.test-build/worker/parse-xml.js";
import assert from "node:assert";
const P = (s) => parseXml(s, () => {});

assert.deepStrictEqual(P("<a><b>hi</b></a>"), { a: { b: "hi" } });
assert.deepStrictEqual(P("<a><b>1</b><b>2</b></a>"), { a: { b: ["1", "2"] } });
assert.deepStrictEqual(P("<a x=\"1\" y='2'><b/></a>"), { a: { "@x": "1", "@y": "2", b: "" } });
assert.deepStrictEqual(P('<a><b c="1">t</b></a>'), { a: { b: { "@c": "1", "#text": "t" } } });
assert.deepStrictEqual(P("<?xml version='1.0'?>\n<a>ok</a>"), { a: "ok" });
assert.deepStrictEqual(P("<!-- <fake> --><a>ok</a><!--x-->"), { a: "ok" });
assert.deepStrictEqual(P("<a><![CDATA[ <b>raw</b> & stuff ]]></a>"), { a: " <b>raw</b> & stuff " });
assert.deepStrictEqual(P("<!DOCTYPE a [ <!ENTITY x 'y'> ]><a>z</a>"), { a: "z" });
assert.deepStrictEqual(P("<a>&lt;tag&gt; &amp; &#65;&#x42;</a>"), { a: "<tag> & AB" });
assert.deepStrictEqual(P("<ns:a ns:x='1'><ns:b>v</ns:b></ns:a>"), {
  "ns:a": { "@ns:x": "1", "ns:b": "v" },
});
assert.deepStrictEqual(P("<a>  \n  <b>  spaced  </b>\n</a>"), { a: { b: "spaced" } });
assert.deepStrictEqual(P("<a><b><c><d>deep</d></c></b></a>"), { a: { b: { c: { d: "deep" } } } });
assert.deepStrictEqual(P("<a disabled>t</a>"), { a: { "@disabled": "", "#text": "t" } });
assert.deepStrictEqual(P("<a x=bare>t</a>"), { a: { "@x": "bare", "#text": "t" } });
assert.deepStrictEqual(P('<a\n  x="1"\n  y="2"\n/>'), { a: { "@x": "1", "@y": "2" } });
assert.deepStrictEqual(P('<r><i id="1"><n>a</n></i><i id="2"><n>b</n></i></r>'), {
  r: {
    i: [
      { "@id": "1", n: "a" },
      { "@id": "2", n: "b" },
    ],
  },
});

let e1 = null;
try {
  P("<a><b></a>");
} catch (e) {
  e1 = e;
}
assert.ok(e1 instanceof XmlError, "mismatched tag must throw XmlError");
let e2 = null;
try {
  P("<a><b>");
} catch (e) {
  e2 = e;
}
assert.ok(e2 instanceof XmlError, "unclosed element must throw");
let e3 = null;
try {
  P("plain text");
} catch (e) {
  e3 = e;
}
assert.ok(e3 instanceof XmlError, "no root must throw");

// big doc + progress
const big =
  "<root>" +
  Array.from(
    { length: 60000 },
    (_, i) => `<item id="${i}"><name>n&amp;${i}</name><v>${i * 3}</v></item>`,
  ).join("") +
  "</root>";
const ticks = [];
const t0 = Date.now();
const out = parseXml(big, (p) => ticks.push(p));
const ms = Date.now() - t0;
assert.strictEqual(out.root.item.length, 60000);
assert.strictEqual(out.root.item[7].name, "n&7");
console.log(
  `big doc: ${(big.length / 1048576).toFixed(1)} MB, ${ms} ms, ${ticks.length} progress ticks`,
);
console.log("ALL XML TESTS PASSED");
