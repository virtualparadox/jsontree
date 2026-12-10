import { expect, test } from "@playwright/test";
import { files } from "./fixtures";
import { fresh, open, rowCount } from "./helpers";

test.beforeEach(async ({ page }) => fresh(page));

test.describe("the page itself", () => {
  test("opens straight into the viewer, no landing page", async ({ page }) => {
    await expect(page.locator("#empty")).toBeVisible();
    await expect(page.locator("#browseBtn")).toBeVisible();
    expect(await page.locator("#drop").count()).toBe(0);
    expect(await page.locator("#ruler").count()).toBe(0);
    expect(await page.locator("#fmt").count()).toBe(0);
  });

  test("nothing is fetched from anywhere else, no fonts, no scripts", async ({ page }) => {
    const external: string[] = [];
    page.on("request", (r) => {
      const u = r.url();
      // blob: is the page handing itself a download; ws: is vite's own reload channel
      if (!/^(http:\/\/localhost:5174|data:|blob:|ws:\/\/localhost:5174)/.test(u)) external.push(u);
    });
    await open(page, files.records);
    await page.click("#expandBtn");
    await page.fill("#q", "gene");
    await page.waitForTimeout(700);
    expect(external).toEqual([]);
    const fontFaces = await page.evaluate(
      () =>
        [...document.styleSheets]
          .flatMap((s) => {
            try {
              return [...s.cssRules];
            } catch {
              return [];
            }
          })
          .filter((r) => r.constructor.name === "CSSFontFaceRule").length,
    );
    expect(fontFaces).toBe(0);
  });

  test("the support link is a plain link, opened safely", async ({ page }) => {
    const a = page.locator("#coffee");
    await expect(a).toBeVisible();
    await expect(a).toHaveAttribute("href", "https://buymeacoffee.com/virtualparadox");
    await expect(a).toHaveAttribute("target", "_blank");
    await expect(a).toHaveAttribute("rel", "noopener noreferrer");
  });
});

test.describe("metadata", () => {
  test("one h1, and it names all three formats", async ({ page }) => {
    const h1 = page.locator("h1");
    await expect(h1).toHaveCount(1);
    const text = (await h1.textContent()) ?? "";
    for (const format of ["JSON", "YAML", "XML"]) expect(text).toContain(format);
    // it must survive a document being opened, the empty card does not
    await open(page, files.sample);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1")).toBeVisible();
  });

  test("canonical, Open Graph and the Twitter card are absolute and per domain", async ({
    page,
  }) => {
    const meta = await page.evaluate(() => {
      const attr = (sel: string, name: string): string =>
        document.querySelector(sel)?.getAttribute(name) ?? "";
      return {
        canonical: attr('link[rel="canonical"]', "href"),
        ogTitle: attr('meta[property="og:title"]', "content"),
        ogDesc: attr('meta[property="og:description"]', "content"),
        ogUrl: attr('meta[property="og:url"]', "content"),
        ogImage: attr('meta[property="og:image"]', "content"),
        card: attr('meta[name="twitter:card"]', "content"),
        description: attr('meta[name="description"]', "content"),
      };
    });
    expect(meta.canonical).toBe("https://jsontree.app/");
    expect(meta.ogUrl).toBe("https://jsontree.app/");
    expect(meta.ogImage).toBe("https://jsontree.app/og-json.png");
    expect(meta.ogTitle).toContain("jsontree.app");
    expect(meta.ogDesc.length).toBeGreaterThan(80);
    expect(meta.description.length).toBeGreaterThan(80);
    expect(meta.card).toBe("summary_large_image");
  });

  test("the social card the tags point at actually exists", async ({ page, request }) => {
    const src = await page.evaluate(
      () => document.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? "",
    );
    const res = await request.get(`/${src.split("/").pop() ?? ""}`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("image/png");
  });

  test("the structured data parses, and the CSP does not eat it", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    const raw = await page.locator('script[type="application/ld+json"]').textContent();
    const graph = (JSON.parse(raw ?? "{}") as { "@graph"?: Array<Record<string, unknown>> })[
      "@graph"
    ];
    const kinds = (graph ?? []).map((n) => n["@type"]);
    // the site and who publishes it, a private person, as on isopennow.com
    expect(kinds).toEqual(expect.arrayContaining(["WebSite", "Person", "SoftwareApplication"]));
    expect(kinds).not.toContain("Organization");
    const data = (graph ?? []).find((n) => n["@type"] === "SoftwareApplication") ?? {};
    expect(data["@type"]).toBe("SoftwareApplication");
    expect(data.url).toBe("https://jsontree.app");
    expect(Array.isArray(data.featureList)).toBe(true);
    expect(errors).toEqual([]);
  });
});

test.describe("theme", () => {
  test("follows the system until asked, then remembers", async ({ page }) => {
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBeUndefined();
    await page.click("#themeBtn");
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    await expect(page.locator("#themeLabel")).toHaveText("Light");
    await page.reload();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
  });

  test("the palette resolves in both themes", async ({ page }) => {
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      const ink = await page.evaluate(() => {
        const probe = document.createElement("span");
        document.body.appendChild(probe);
        probe.style.color = "var(--ink)";
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      });
      // light-dark() must resolve to a real colour, not fall back to black
      expect(ink).toMatch(/^rgba?\(/);
      expect(ink).not.toBe("rgba(0, 0, 0, 0)");
    }
  });
});

test.describe("the details panel", () => {
  test("the chevron points the way the panel will move", async ({ page }) => {
    // the panel only exists once there is something to show details of
    await open(page, files.sample);
    await expect(page.locator("#rail")).toBeVisible();
    await expect(page.locator("#railBtn")).toHaveText("»");
    await expect(page.locator("#railBtn")).toHaveAttribute("aria-expanded", "true");
    await page.click("#railBtn");
    await expect(page.locator("#rail")).toBeHidden();
    await expect(page.locator("#railBtn")).toHaveText("«");
    await page.click("#railBtn");
    await expect(page.locator("#rail")).toBeVisible();
  });

  test("it is the last control in the toolbar", async ({ page }) => {
    const id = await page.evaluate(() => document.querySelector(".toolbar")!.lastElementChild!.id);
    expect(id).toBe("railBtn");
  });

  test("selecting a row fills the inspector and the context block", async ({ page }) => {
    await open(page, files.records);
    await page.click("#expandBtn");
    await page.locator(".row").filter({ hasText: "gene:" }).first().click();
    await expect(page.locator("#ctx")).toBeVisible();
    await expect(page.locator("#railPathText")).toContainText("$.records");
    await expect(page.locator("#ctxParent")).toContainText("$.records[");
    await expect(page.locator("#ctxPos")).toContainText(" of ");
    await expect(page.locator("#ctxUses")).toContainText("64× in file");
  });

  test("a line with nothing to say hides rather than printing a stray comma", async ({ page }) => {
    await open(page, files.records);
    // the root has no parent and no position among siblings; it does have a
    // length, which for a container is the size of its JSON
    await page.locator(".row").first().click();
    await expect(page.locator("#ctx")).toBeVisible();
    await expect(page.locator("#ctxParentRow")).toBeHidden();
    await expect(page.locator("#ctxPosRow")).toBeHidden();
    await expect(page.locator("#ctxDepthRow")).toBeVisible();
    await expect(page.locator("#ctxLenRow")).toBeVisible();
    // nothing anywhere in the block should be a lone punctuation mark
    expect((await page.locator("#ctx").innerText()).trim()).not.toMatch(/(^|\n)\s*[,.;-]\s*($|\n)/);
  });
});

test.describe("first contact", () => {
  test("the panel stays out of the way until there is a document", async ({ page }) => {
    await expect(page.locator("#rail")).toBeHidden();
    await open(page, files.sample);
    await expect(page.locator("#rail")).toBeVisible();
  });

  // On a phone the panel is a sheet across the bottom, and it used to sit on
  // top of the only three buttons that can open a file.
  for (const [label, width, height] of [
    ["phone", 390, 844],
    ["small phone", 320, 720],
    ["tablet", 820, 1180],
    ["laptop", 1440, 820],
  ] as const) {
    test(`the file buttons are reachable on a ${label}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      for (const id of ["#browseBtn", "#pasteBtn", "#demoBtn"]) {
        const reachable = await page.evaluate((sel) => {
          const b = document.querySelector(sel)!.getBoundingClientRect();
          const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
          return hit === document.querySelector(sel);
        }, id);
        expect(reachable, `${id} is covered by something`).toBe(true);
      }
      // and nothing pushes the page wider than the window
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);

      // There has to be somewhere to actually type. Measured from geometry, not
      // from clientWidth: on a form control Firefox subtracts the padding from
      // clientWidth and Chromium does not, so the same layout reads differently.
      const typable = await page.evaluate(() => {
        const i = document.getElementById("q") as HTMLInputElement;
        const cs = getComputedStyle(i);
        return (
          i.getBoundingClientRect().width -
          parseFloat(cs.paddingLeft) -
          parseFloat(cs.paddingRight) -
          parseFloat(cs.borderLeftWidth) -
          parseFloat(cs.borderRightWidth)
        );
      });
      expect(typable).toBeGreaterThan(90);
    });
  }

  test("nothing selected shows nothing, not a stray punctuation mark", async ({ page }) => {
    await open(page, files.sample);
    expect(((await page.locator("#railKind").textContent()) ?? "").trim()).toBe("");
    expect(((await page.locator("#statusPath").textContent()) ?? "").trim()).toBe("");
  });
});

test.describe("the sticky ancestor stack", () => {
  test("names the record you are inside once you scroll into one", async ({ page }) => {
    await open(page, files.records);
    await page.click("#expandBtn");
    await expect.poll(() => rowCount(page)).toBeGreaterThan(400);
    await expect(page.locator("#ancestors .anc")).toHaveCount(0);

    await page.evaluate(() => (document.getElementById("scroll")!.scrollTop = 60 * 24));
    await expect
      .poll(() => page.locator("#ancestors .anc").count(), {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
    await expect(page.locator("#ancestors")).toContainText("records");
  });

  test("clicking an entry goes to it", async ({ page }) => {
    await open(page, files.records);
    await page.click("#expandBtn");
    await expect.poll(() => rowCount(page)).toBeGreaterThan(400);
    await page.evaluate(() => (document.getElementById("scroll")!.scrollTop = 60 * 24));
    await expect
      .poll(() => page.locator("#ancestors .anc").count(), {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
    await page.locator("#ancestors .anc").first().click();
    await page.waitForTimeout(400);
    expect(await page.locator("#statusPath").textContent()).toMatch(/^\$/);
  });

  test("a deep document elides the middle instead of eating the viewport", async ({ page }) => {
    await open(page, files.deep);
    await page.click("#expandBtn");
    // scrolling before the rows exist would clamp straight back to the top
    await expect.poll(() => rowCount(page)).toBeGreaterThan(40);
    await page.evaluate(() => (document.getElementById("scroll")!.scrollTop = 9999));
    await expect
      .poll(() => page.locator("#ancestors .anc.elided").count(), {
        timeout: 15_000,
      })
      .toBe(1);
    expect(await page.locator("#ancestors .anc").count()).toBeLessThanOrEqual(4);
  });

  test("a revealed match never lands behind the stack", async ({ page }) => {
    await open(page, files.records);
    await page.click("#expandBtn");
    await expect.poll(() => rowCount(page)).toBeGreaterThan(400);
    await page.fill("#q", "NPR-4230");
    await page.waitForTimeout(700);
    await page.click("#nextHit");
    await page.waitForTimeout(500);
    const clear = await page.evaluate(() => {
      const sel = document.querySelector<HTMLElement>(".row.sel");
      const stack = document.getElementById("ancestors")!.getBoundingClientRect();
      if (!sel) return false;
      return sel.getBoundingClientRect().top >= stack.bottom - 1;
    });
    expect(clear).toBe(true);
  });
});

test.describe("status bar", () => {
  test("metadata on the left, path and counts against the right edge", async ({ page }) => {
    await open(page, files.sample);
    await page.locator(".row").nth(2).click();
    await page.waitForTimeout(300);
    const geo = await page.evaluate(() => {
      const bar = document.querySelector(".statusbar")!.getBoundingClientRect();
      const btn = document.getElementById("dlAll")!.getBoundingClientRect();
      const el = document.querySelector(".statusbar")!;
      return { dead: bar.right - btn.right, wraps: el.scrollHeight > el.clientHeight + 1 };
    });
    expect(geo.dead).toBeLessThan(2);
    expect(geo.wraps).toBe(false);
    await expect(page.locator("#metabar")).toContainText("sample.json");
    await expect(page.locator("#statusPath")).toContainText("$");
    await expect(page.locator("#statusRows")).toContainText("rows");
  });
});

test.describe("reset", () => {
  test("asks first, and Escape or Cancel changes nothing", async ({ page }) => {
    await open(page, files.sample);
    await expect(page.locator("#resetBtn")).toBeEnabled();
    await page.click("#resetBtn");
    await expect(page.locator("#ask")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.locator("#ask")).toBeHidden();
    await expect(page.locator("#empty")).toBeHidden();

    await page.click("#resetBtn");
    await page.locator("#ask .btn.sec").click();
    await expect(page.locator("#ask")).toBeHidden();
    await expect(page.locator("#empty")).toBeHidden();
  });

  test("confirming goes back to the start without touching preferences", async ({ page }) => {
    await open(page, files.sample);
    await page.click("#fontUp");
    await page.fill("#q", "unicode");
    await page.waitForTimeout(600);

    await page.click("#resetBtn");
    await page.locator("#ask .btn.danger").click();
    await expect(page.locator("#empty")).toBeVisible();

    expect(await page.locator(".row").count()).toBe(0);
    await expect(page.locator("#metabar")).toContainText("No file loaded");
    await expect(page.locator("#q")).toHaveValue("");
    await expect(page.locator("#resetBtn")).toBeDisabled();
    await expect(page.locator("#fontVal")).toHaveText("14");
  });

  test("the app works again afterwards", async ({ page }) => {
    await open(page, files.sample);
    await page.click("#resetBtn");
    await page.locator("#ask .btn.danger").click();
    await expect(page.locator("#empty")).toBeVisible();
    await open(page, files.xml);
    await expect(page.locator("#metabar")).toContainText("sample.xml");
  });

  test("reset is disabled while nothing is loaded", async ({ page }) => {
    await expect(page.locator("#resetBtn")).toBeDisabled();
  });
});

test.describe("keyboard", () => {
  test("slash focuses the search box; arrows and Home/End move the selection", async ({ page }) => {
    await open(page, files.ndjson);
    await page.locator("#scroll").click();
    await page.keyboard.press("Home");
    await page.waitForTimeout(200);
    expect(
      await page.evaluate(() => document.querySelector<HTMLElement>(".row.sel")?.dataset.i),
    ).toBe("0");

    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(200);
    expect(
      await page.evaluate(() => document.querySelector<HTMLElement>(".row.sel")?.dataset.i),
    ).toBe("5");

    await page.keyboard.press("End");
    await page.waitForTimeout(300);
    expect(await page.locator(".row.ph").count()).toBe(0);

    await page.keyboard.press("/");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("q");
  });
});

test.describe("narrow viewport", () => {
  test("survives 320 px without scrolling sideways", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await open(page, files.sample);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await expect(page.locator("#q")).toBeVisible();
    expect(await page.locator(".row").count()).toBeGreaterThan(0);
  });
});

// The five buttons in the search field are the most capable and least legible
// thing on the page, and the size question is the one every visitor with a big
// file arrives with. Both are answered on screen now, so both are tested.
test.describe("explaining itself", () => {
  test("the ? opens the search manual, and three things close it", async ({ page }) => {
    await expect(page.locator("#helpPop")).toBeHidden();

    await page.click("#helpBtn");
    await expect(page.locator("#helpPop")).toBeVisible();
    await expect(page.locator("#helpBtn")).toHaveAttribute("aria-expanded", "true");

    await page.keyboard.press("Escape");
    await expect(page.locator("#helpPop")).toBeHidden();

    await page.click("#helpBtn");
    await page.click("#metabar"); // anywhere outside it
    await expect(page.locator("#helpPop")).toBeHidden();

    await page.click("#helpBtn");
    await page.click("#helpBtn"); // and the button itself is a toggle
    await expect(page.locator("#helpPop")).toBeHidden();
    await expect(page.locator("#helpBtn")).toHaveAttribute("aria-expanded", "false");
  });

  test("it stays inside the viewport and explains every button in the field", async ({ page }) => {
    // 1024 is the narrowest width the ? survives to, so it is where the
    // clamping has to hold; 620 high is where the panel has to shrink instead.
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1024, height: 620 },
    ]) {
      await page.setViewportSize(size);
      await page.click("#helpBtn");
      await expect(page.locator("#helpPop")).toBeVisible();
      const pop = (await page.locator("#helpPop").boundingBox())!;
      expect(pop.x).toBeGreaterThanOrEqual(0);
      expect(pop.x + pop.width).toBeLessThanOrEqual(size.width);
      expect(pop.y + pop.height).toBeLessThanOrEqual(size.height);
      await page.keyboard.press("Escape");
    }
    await page.click("#helpBtn");

    // the glyphs in the manual are the buttons in the field, not a paraphrase
    // trimmed: these are element contents, and whether the markup puts them on
    // their own line is the formatter's business rather than this test's
    const text = async (sel: string): Promise<string[]> =>
      (await page.locator(sel).allTextContents()).map((t) => t.trim()).sort();
    expect(await text("#helpPop .glyph")).toEqual(await text(".opts .opt"));
  });

  test("the manual leaves with the buttons it describes", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(page.locator(".opts")).toBeHidden();
    await expect(page.locator("#helpBtn")).toBeHidden();
  });

  test("hovering a control draws our own tooltip, not the browser's", async ({ page }) => {
    await open(page, files.sample);
    expect(await page.getAttribute("#railBtn", "title")).toBeNull();
    expect(await page.getAttribute("#optRe", "title")).toBeNull();

    await page.hover("#railBtn");
    await expect(page.locator("#tip")).toBeVisible();
    await expect(page.locator("#tip")).toContainText("details panel");

    // the chevron is the last control in the row, so this is where clamping bites
    const tip = await page.locator("#tip").boundingBox();
    const size = page.viewportSize()!;
    expect(tip!.x).toBeGreaterThanOrEqual(0);
    expect(tip!.x + tip!.width).toBeLessThanOrEqual(size.width);

    await page.hover("#q");
    await expect(page.locator("#tip")).toBeHidden();
  });

  test("the empty card says how big a file fits, in this browser", async ({ page }, info) => {
    await expect(page.locator(".limits")).toBeVisible();
    await expect(page.locator(".limits")).toContainText("512 MB");
    // the engine probe is behavioural, so each project should recognise itself
    await expect(page.locator('.lim[data-here="1"]')).toHaveAttribute(
      "data-engine",
      info.project.name,
    );
  });

  test("Why? goes to where the numbers come from", async ({ page }) => {
    await page.click(".limits .why");
    await expect(page).toHaveURL(/\/browser-json-size-limit\/$/);
    await expect(page.locator("h1")).toContainText("How big a JSON file");
  });

  test("the size line goes away once there is a document to look at", async ({ page }) => {
    await open(page, files.sample);
    await expect(page.locator(".limits")).toBeHidden();
  });
});
