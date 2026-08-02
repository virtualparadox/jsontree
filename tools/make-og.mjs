/**
 * Renders the social card for each brand into public/og-*.png.
 *
 *   node tools/make-og.mjs
 *
 * Generated rather than drawn by hand so the card cannot drift from the app:
 * it is built from the same palette and the same typeface, and regenerating it
 * after a design change costs one command.
 */
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const WIDTH = 1200;
const HEIGHT = 630;

const BRANDS = [
  { file: "og-json.png", name: "jsontree", tagline: "JSON, YAML and XML viewer" },
  { file: "og-yaml.png", name: "yamltree", tagline: "YAML, JSON and XML viewer" },
  { file: "og-xml.png", name: "xmltree", tagline: "XML, JSON and YAML viewer" },
];

/** The dark half of the app's palette, copied so the card needs no build step. */
const C = {
  paper: "#0c1619",
  panel: "#111f23",
  ink: "#dae7e9",
  graphite: "#93a9af",
  rule: "#25393f",
  grid: "#1a2d33",
  azure: "#5cafea",
  str: "#4fc9a5",
  num: "#e9a65b",
  meta: "#7f959b",
};

const MONO = 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

/** A few rows of the real thing, so the card shows the product and not a logo. */
const ROWS = [
  { depth: 0, key: "records", type: "array 64", open: true },
  { depth: 1, key: "0", type: "object 7", open: true, index: true },
  { depth: 2, key: "sampleId", value: '"NPR-4180"', colour: C.str, type: "string 8" },
  { depth: 2, key: "gene", value: '"HLA-A"', colour: C.str, type: "string 5" },
  { depth: 2, key: "readDepth", value: "820", colour: C.num, type: "number" },
];

/**
 * One row, on one line. The row is `white-space: pre`, so any newline or indent
 * in this template would be rendered rather than ignored.
 */
function rowHtml(row) {
  const span = (colour, text) => `<span style="color:${colour}">${text}</span>`;
  const caret = span(C.graphite, row.open ? "▾" : "·");
  const key = span(row.index ? C.graphite : C.ink, row.key);
  const value = row.value ? span(row.colour, row.value) : "";
  const guide = row.depth * 26;
  return (
    `<div class="row" style="padding-left:${18 + guide}px;--pad:${guide}px">` +
    `${caret} ${key}${span(C.meta, ": ")}${value}` +
    `<span class="ty">${row.type}</span></div>`
  );
}

function cardHtml(brand) {
  return `<style>
    *{box-sizing:border-box;margin:0}
    body{width:${WIDTH}px;height:${HEIGHT}px;background:${C.paper};color:${C.ink};
         font:16px/1.5 ${MONO};overflow:hidden;
         display:flex;flex-direction:column;justify-content:space-between;padding:64px 72px}
    .mark{font-size:52px;font-weight:600;letter-spacing:-.02em;display:flex;align-items:baseline}
    .mark i{font-style:normal;color:${C.graphite}}
    .dot{width:14px;height:14px;border-radius:50%;background:${C.azure};margin:0 10px;
         transform:translateY(-4px)}
    h1{font-size:34px;font-weight:400;color:${C.graphite};letter-spacing:.01em;margin-top:18px}
    .promise{font-size:20px;color:${C.azure};margin-top:26px;display:flex;align-items:center;gap:12px}
    .promise b{width:11px;height:11px;background:${C.azure};display:inline-block}
    .tree{background:${C.panel};border:1px solid ${C.rule};border-radius:6px;
          padding:18px 0;font-size:21px;overflow:hidden}
    .row{position:relative;white-space:pre;height:40px;line-height:40px;
         background-image:repeating-linear-gradient(to right,${C.grid} 0 1px,transparent 1px 26px);
         background-repeat:no-repeat;background-position:18px 0;
         background-size:var(--pad,0) 100%}
    .ty{position:absolute;right:22px;color:${C.meta};font-size:17px}
  </style>
  <div>
    <div class="mark">${brand.name}<span class="dot"></span><i>app</i></div>
    <h1>${brand.tagline}</h1>
    <div class="promise"><b></b>Hundreds of megabytes. Nothing leaves your browser.</div>
  </div>
  <div class="tree">${ROWS.map(rowHtml).join("")}</div>`;
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
mkdirSync(OUT, { recursive: true });

for (const brand of BRANDS) {
  await page.setContent(cardHtml(brand));
  writeFileSync(join(OUT, brand.file), await page.screenshot());
  console.log(`  ${brand.file}  ${WIDTH}×${HEIGHT}`);
}

await browser.close();
