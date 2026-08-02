import { defineConfig, type Plugin } from "vite";
import { execSync } from "node:child_process";
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

// One codebase, three domains. Build with:
//   BRAND=json npm run build   -> jsontree.app
//   BRAND=yaml npm run build   -> yamltree.app
//   BRAND=xml  npm run build   -> xmltree.app
// The engine is identical; only the wordmark and the page metadata differ.
interface Brand {
  name: string;
  host: string;
  /** the <h1>: what the page is, in the words people search for */
  tagline: string;
  title: string;
  description: string;
  og: string;
}

const BRANDS: Record<string, Brand> = {
  json: {
    name: "jsontree",
    host: "jsontree.app",
    tagline: "JSON, YAML and XML viewer",
    title: "jsontree.app: JSON, YAML and XML viewer for very large files",
    description:
      "Open a large JSON, YAML or XML file and read it as a collapsible, searchable tree. Handles hundreds of megabytes. Everything runs in your browser. Nothing is uploaded, nothing is stored.",
    og: "/og-json.png",
  },
  yaml: {
    name: "yamltree",
    host: "yamltree.app",
    tagline: "YAML, JSON and XML viewer",
    title: "yamltree.app: YAML, JSON and XML viewer for very large files",
    description:
      "Open a large YAML, JSON or XML file and read it as a collapsible, searchable tree. Multi-document streams included. Everything runs in your browser. Nothing is uploaded, nothing is stored.",
    og: "/og-yaml.png",
  },
  xml: {
    name: "xmltree",
    host: "xmltree.app",
    tagline: "XML, JSON and YAML viewer",
    title: "xmltree.app: XML, JSON and YAML viewer for very large files",
    description:
      "Open a large XML, JSON or YAML file and read it as a collapsible, searchable tree. Handles hundreds of megabytes. Everything runs in your browser. Nothing is uploaded, nothing is stored.",
    og: "/og-xml.png",
  },
};

/**
 * The written pages.
 *
 * Source lives in pages/<slug>/index.html and is served at /<slug>/. They carry
 * no JavaScript at all: the tool is one viewport that never scrolls, and these
 * are the opposite, so they share the palette and nothing else.
 */
const PAGES = [
  { slug: "large-json-files", nav: "Large JSON files" },
  { slug: "browser-json-size-limit", nav: "Browser size limit" },
  { slug: "ndjson", nav: "NDJSON" },
  { slug: "multi-document-yaml", nav: "Multi-document YAML" },
  { slug: "xml-as-a-tree", nav: "XML as a tree" },
  { slug: "privacy", nav: "Privacy" },
];

const REPO = "https://github.com/virtualparadox/jsontree";

const key = process.env.BRAND ?? "json";
const brand = BRANDS[key] ?? BRANDS.json;
const origin = `https://${brand.host}`;

/**
 * What is in this build, asked of git.
 *
 * Cloudflare gives every deploy a version id of its own, but that id knows
 * nothing about the source, so when something looks wrong on the live site
 * there is no way back from it to a commit. `git describe` answers the
 * question properly: the last tag, how far past it we are, the commit, and a
 * `-dirty` suffix when the tree had uncommitted work in it. A build can
 * therefore never claim to be a release it is not.
 *
 * Falls back to "unknown" rather than failing the build: a tarball with no
 * .git directory should still compile.
 */
function stamp(): { version: string; commit: string; built: string } {
  const git = (cmd: string): string => {
    try {
      return execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] })
        .toString()
        .trim();
    } catch {
      return "";
    }
  };
  return {
    version: git("git describe --tags --always --dirty") || "unknown",
    commit: git("git rev-parse HEAD") || "unknown",
    built: new Date().toISOString(),
  };
}

const build = stamp();

/** Header and footer for the written pages, so six files cannot drift apart. */
const pageTop =
  `<header class="top">` +
  `<a class="mark" href="/"><b>${brand.name}</b><span class="dot" aria-hidden="true"></span><i>app</i></a>` +
  `<span class="spacer"></span>` +
  `<a class="open" href="/">Open a file</a>` +
  `</header>`;

const pageFoot =
  `<footer><nav>` +
  PAGES.map((p) => `<a href="/${p.slug}/">${p.nav}</a>`).join("") +
  `</nav><p>${brand.host}. Everything runs in your browser. ` +
  `<a href="${REPO}" rel="noopener">Source on GitHub</a>.</p></footer>`;

/** The same links, small, on the card the tool shows before a file is open. */
const cardLinks = PAGES.filter((p) => p.slug !== "privacy")
  .map((p) => `<a href="/${p.slug}/">${p.nav}</a>`)
  .join('<span aria-hidden="true"> · </span>');

/**
 * Structured data, as a data block rather than a script.
 *
 * `script-src 'self'` in public/_headers does not block this: a type the
 * browser will not execute is never prepared as a script in the first place.
 */
const jsonLd = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: brand.host,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "Any browser",
  url: origin,
  description: brand.description,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  featureList: [
    "Opens files of several hundred megabytes",
    "Collapsible tree with virtual scrolling",
    "Search keys, values or both, with regular expressions",
    "JSON, NDJSON, YAML and XML",
    "Runs entirely in the browser; no upload",
  ],
});

/**
 * Puts the per-domain metadata into the static HTML.
 *
 * It has to happen at build time rather than in main.ts: anything that reads
 * the markup without running scripts, every crawler's first pass, every link
 * unfurler, would otherwise see one domain's title on all three.
 */
function brandHtml(): Plugin {
  return {
    name: "brand-html",
    // "pre", because the placeholders sit inside href and content attributes:
    // Vite's own HTML pass runs decodeURI over those, and "%OR" in %ORIGIN%
    // looks to it like a malformed percent escape.
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html
          .replaceAll("%TITLE%", brand.title)
          .replaceAll("%DESCRIPTION%", brand.description)
          .replaceAll("%BRANDNAME%", brand.name)
          .replaceAll("%HOST%", brand.host)
          .replaceAll("%TAGLINE%", brand.tagline)
          .replaceAll("%ORIGIN%", origin)
          .replaceAll("%OGIMAGE%", origin + brand.og)
          .replaceAll("%VERSION%", build.version)
          .replaceAll("%COMMIT%", build.commit.slice(0, 7))
          .replaceAll("%COMMITURL%", `${REPO}/commit/${build.commit}`)
          .replaceAll("%JSONLD%", jsonLd)
          .replaceAll("%TOP%", pageTop)
          .replaceAll("%FOOT%", pageFoot)
          .replaceAll("%CARDLINKS%", cardLinks);
      },
    },
  };
}

/**
 * The written pages are authored under pages/<slug>/ so the repository stays
 * tidy, but they are served at /<slug>/.
 *
 * Done on disk after the build rather than by renaming bundle entries: Vite's
 * own HTML plugin emits those files later than any generateBundle hook here can
 * reach. Every asset reference in them is absolute, so moving the file changes
 * nothing about what it loads.
 *
 * The same pass drops the empty source maps. An HTML entry with no script still
 * produces a chunk, and with sourcemaps on that leaves a .js.map behind with no
 * .js to go with it.
 */
function flattenPages(): Plugin {
  return {
    name: "flatten-pages",
    /** The same clean URLs during development, or the links would only work
     *  in a build and nobody would notice a broken one until deploy. */
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const path = (req.url ?? "").split("?")[0].replace(/\/$/, "");
        if (PAGES.some((p) => "/" + p.slug === path)) req.url = `/pages${path}/index.html`;
        next();
      });
    },
    closeBundle() {
      const dist = here("dist");
      const from = join(dist, "pages");
      if (existsSync(from)) {
        for (const slug of readdirSync(from)) {
          const target = join(dist, slug);
          rmSync(target, { recursive: true, force: true });
          renameSync(join(from, slug), target);
        }
        rmSync(from, { recursive: true, force: true });
      }
      const assets = join(dist, "assets");
      if (!existsSync(assets)) return;
      for (const file of readdirSync(assets)) {
        if (!file.endsWith(".js.map")) continue;
        if (existsSync(join(assets, file.slice(0, -4)))) continue;
        rmSync(join(assets, file));
      }
    },
  };
}

/**
 * /version.json, so what is live can be checked with one curl.
 *
 * The meta tag in the markup says the same thing, but a machine readable file
 * is what you want at three in the morning when the question is "is the fix
 * actually out, or am I looking at a cached page".
 */
function version(): Plugin {
  const body = JSON.stringify({ ...build, brand: brand.host }, null, 2) + "\n";
  return {
    name: "version",
    /** Served in development as well, so the file exists in the place the
     *  tests look and cannot quietly stop being emitted by the build. */
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? "").split("?")[0] !== "/version.json") return next();
        res.setHeader("content-type", "application/json");
        res.end(body);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: body });
    },
  };
}

/** Crawler files. Cheap, and the only way a new page gets found quickly. */
function sitemap(): Plugin {
  return {
    name: "sitemap",
    generateBundle() {
      const urls = [
        `  <url><loc>${origin}/</loc><changefreq>monthly</changefreq><priority>1.0</priority></url>`,
        ...PAGES.map(
          (p) =>
            `  <url><loc>${origin}/${p.slug}/</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>`,
        ),
      ];
      this.emitFile({
        type: "asset",
        fileName: "sitemap.xml",
        source:
          '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
          urls.join("\n") +
          "\n</urlset>\n",
      });
      this.emitFile({
        type: "asset",
        fileName: "robots.txt",
        source: `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`,
      });
    },
  };
}

export default defineConfig({
  plugins: [brandHtml(), flattenPages(), version(), sitemap()],
  worker: {
    format: "es",
  },
  build: {
    target: "es2022",
    sourcemap: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        app: here("index.html"),
        ...Object.fromEntries(PAGES.map((p) => [p.slug, here(`pages/${p.slug}/index.html`)])),
      },
    },
  },
});
