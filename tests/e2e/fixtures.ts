/**
 * Sample documents, written to disk on import.
 *
 * Generated rather than committed: two of them are only interesting because of
 * their exact byte encoding, and one is 4 kB of noise. Regenerating costs
 * milliseconds and keeps the repository readable.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const FIX = join(dirname(fileURLToPath(import.meta.url)), ".fixtures");
mkdirSync(FIX, { recursive: true });

function w(name: string, data: string | Uint8Array): string {
  const p = join(FIX, name);
  writeFileSync(p, data);
  return p;
}

const deepDoc: Record<string, unknown> = {};
{
  let cur = deepDoc;
  for (let i = 0; i < 45; i++) {
    cur[`level_${i}`] = {};
    cur = cur[`level_${i}`] as Record<string, unknown>;
  }
  cur.bottom = "reached";
}

const genes = ["HLA-A", "HLA-B", "HLA-C", "HLA-DRB1", "HLA-DQB1"];
const records = Array.from({ length: 64 }, (_, i) => ({
  sampleId: `NPR-${4180 + i}`,
  gene: genes[i % genes.length],
  allele: `${genes[i % genes.length].replace("HLA-", "")}*02:01:01:01`,
  readDepth: 820 + ((i * 37) % 900),
  passedQc: i % 3 !== 0,
  flags: i % 3 === 0 ? ["DEPTH_BELOW_MIN", "STRAND_BIAS"] : [],
  calledAt: `2026-07-${String(10 + (i % 18)).padStart(2, "0")}T09:0${i % 6}:12Z`,
}));

export const files = {
  /** every scalar kind, an empty container of each, a clipped value */
  sample: w(
    "sample.json",
    JSON.stringify({
      unicode: "héllo, ő ű 😀 中文",
      long: "x".repeat(1000),
      empty_obj: {},
      empty_arr: [],
      nums: [0, -1, 3.14, 1e300, -0],
      bools: [true, false, null],
      nested: { a: { b: { c: [1, [2, [3, [4]]]] } } },
    }),
  ),
  /** deep enough that the ancestor stack has to elide its middle */
  records: w("records.json", JSON.stringify({ features: ["MISMATCH_INFO", "CONSENSUS"], records })),
  ndjson: w(
    "sample.ndjson",
    Array.from({ length: 500 }, (_, i) => JSON.stringify({ i, name: `row_${i}` })).join("\n"),
  ),
  yaml: w(
    "sample.yaml",
    "service: api\nreplicas: 3\ndefaults: &def\n  retries: 5\nstaging:\n  <<: *def\n  host: staging.example.dev\nports: [80, 443]\n",
  ),
  /** one stream, two documents, every Kubernetes manifest ever */
  multiYaml: w(
    "multi.yaml",
    "apiVersion: v1\nkind: Service\nmetadata:\n  name: api\n---\napiVersion: v1\nkind: Deployment\nmetadata:\n  name: api\n",
  ),
  xml: w(
    "sample.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE catalog [ <!ENTITY unused "x"> ]>
<!-- a comment -->
<?target instruction?>
<catalog kind="books" count="2">
  <book id="1" lang="en">
    <title>Dune &amp; Sons</title>
    <note><![CDATA[  keeps   whitespace  ]]></note>
  </book>
  <book id="2"><title>&#65;&#x42;C</title></book>
  <empty/>
</catalog>`,
  ),
  deep: w("deep.json", JSON.stringify(deepDoc)),
  scalar: w("scalar.json", "42"),
  bom: w("bom.json", "﻿" + JSON.stringify({ bom: "stripped", n: [1, 2, 3] })),
  utf16le: w("utf16le.json", new Uint8Array([0xff, 0xfe, ...utf16(false, '{"a":1}')])),
  utf16be: w("utf16be.json", new Uint8Array([0xfe, 0xff, ...utf16(true, '{"a":1}')])),

  /** keys and values that must be escaped, not executed */
  xss: w(
    "xss.json",
    JSON.stringify({
      "<script>alert(1)</script>": "<img src=x onerror=alert(2)>",
      "a&b": 'quote " and <angle> and & amp',
      "@attr": "special key styling",
    }),
  ),

  /**
   * A subtree whose JSON is past the 20 000 characters the panel will show.
   * The panel clips it and marks the clip; copying has to not.
   */
  bulk: w(
    "bulk.json",
    JSON.stringify({
      rows: Array.from({ length: 400 }, (_, i) => ({
        id: i,
        tag: `read_${i}`,
        quality: 30 + (i % 9),
        note: "sequenced on the second run",
      })),
    }),
  ),

  /** search: known match counts, plus a value long enough to scroll sideways */
  search: w(
    "search.json",
    JSON.stringify({
      alpha: "beta",
      beta: "alpha",
      gamma: ["alpha", "ALPHA", "Alpha"],
      seq: "ACGT".repeat(1250),
    }),
  ),
  /** search: a shape that would come out backwards if hits were not ordered */
  order: w(
    "order.json",
    JSON.stringify({
      k1_x: { k2_x: "val_x", other: "val_x" },
      k3_x: [{ k4_x: 9 }],
      k5_x: "tail_x",
    }),
  ),

  /** parse failures, each on a line we can name */
  badJson: w(
    "bad.json",
    '{\n  "a": 1,\n  "b": [1, 2, 3],\n  "c": {\n    "d":,\n    "e": 5\n  }\n}\n',
  ),
  badYaml: w("bad.yaml", "a: 1\nb:\n  - x\n c: 2\nd: 3\n"),
  badXml: w("bad.xml", '<?xml version="1.0"?>\n<root>\n  <a>\n    <b>text</b>\n  </c>\n</root>\n'),
  badNdjson: w("bad.ndjson", '{"i":0}\n{"i":1}\n{"i":2,}\n{"i":3}\n{"i":4}\n'),
  /** one line, thousands of characters, fault far along it */
  minified: w(
    "minified.json",
    "{" + Array.from({ length: 400 }, (_, i) => `"k${i}":${i}`).join(",") + ',"bad":,"tail":1}',
  ),
  empty: w("empty.json", "   \n  "),

  /** detection: content and extension disagreeing, or no extension at all */
  txtJson: w("data.txt", '{"hello":"world","n":[1,2]}'),
  noExt: w("noext", "service: api\nreplicas: 3\n"),
  svg: w("pic.svg", '<svg width="10"><g id="a"/></svg>'),
};

function utf16(bigEndian: boolean, s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    out.push(...(bigEndian ? [c >> 8, c & 0xff] : [c & 0xff, c >> 8]));
  }
  return out;
}
