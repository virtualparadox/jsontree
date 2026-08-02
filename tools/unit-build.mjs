/**
 * Compiles the modules the unit tests import, into .test-build/.
 *
 * The unit tests run in plain node with no bundler and no test framework, so
 * the TypeScript has to become JavaScript first. Two things are worth knowing:
 *
 * 1. Only modules that touch no DOM at import time can be listed here. That is
 *    a design constraint on the code as much as on the tests: a module that
 *    reads the document as it loads cannot be tested without a browser, and
 *    the ones below were split out precisely so they would not.
 *
 * 2. tsc emits `from "./dom"` and node's ESM loader insists on `from
 *    "./dom.js"`. Rather than write .js extensions all through source that
 *    Vite would rather not see, the extension is added afterwards, here.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(root, ".test-build");

/** Everything the unit tests reach for, plus what those files import. */
const MODULES = [
  "src/dom.ts",
  "src/highlight.ts",
  "src/prefs.ts",
  "src/protocol.ts",
  "src/rows.ts",
  "src/share-codec.ts",
  "src/worker/parse-json.ts",
  "src/worker/parse-xml.ts",
];

rmSync(outDir, { recursive: true, force: true });

execFileSync(
  "npx",
  [
    "tsc",
    ...MODULES,
    "--target",
    "es2022",
    "--module",
    "esnext",
    "--moduleResolution",
    "bundler",
    "--outDir",
    ".test-build",
    "--strict",
    // dom for the type declarations only; nothing here runs against a document
    "--lib",
    "es2022,dom",
  ],
  { cwd: root, stdio: "inherit" },
);

let patched = 0;
for (const file of readdirSync(outDir, { recursive: true })) {
  if (typeof file !== "string" || !file.endsWith(".js")) continue;
  const path = join(outDir, file);
  const before = readFileSync(path, "utf8");
  const after = before.replace(/(\bfrom\s+")(\.[^"]+)(")/g, (m, a, spec, b) =>
    spec.endsWith(".js") ? m : `${a}${spec}.js${b}`,
  );
  if (after !== before) {
    writeFileSync(path, after);
    patched++;
  }
}
console.log(`unit build: ${MODULES.length} modules, ${patched} rewritten for node`);
