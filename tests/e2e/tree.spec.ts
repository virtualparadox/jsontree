import { expect, test } from "@playwright/test";
import { files } from "./fixtures";
import { fresh, open, rowCount, rowTexts } from "./helpers";

test.beforeEach(async ({ page }) => fresh(page));

test.describe("rows", () => {
  test("every row carries a type ledger", async ({ page }) => {
    await open(page, files.sample);
    await page.click("#expandBtn");
    const ledgers = await page.locator(".row .ty").allTextContents();
    expect(ledgers.length).toBeGreaterThan(5);
    expect(ledgers.some((t) => /^object \d/.test(t))).toBe(true);
    expect(ledgers.some((t) => /^string \d/.test(t))).toBe(true);
    expect(ledgers).toContain("number");
    expect(ledgers).toContain("boolean");
  });

  test("the ledger counts characters, not the clipped display value", async ({ page }) => {
    await open(page, files.sample);
    const row = page.locator(".row").filter({ hasText: "long:" }).first();
    await expect(row.locator(".ty")).toHaveText("string 1,000");
    const shown = (await row.locator(".v-string").textContent()) ?? "";
    expect(shown.length).toBeLessThan(460);
    expect(shown).toContain("…");
  });

  test("a closed container previews what is inside it", async ({ page }) => {
    await open(page, files.sample);
    await page.click("#collapseBtn");
    // collapseAll re-opens the root on purpose, so the previews to look at are
    // its children
    await expect(page.locator(".row").filter({ hasText: "nested:" })).toContainText("{ a }");
    const text = (await rowTexts(page)).join(" ");
    expect(text).toMatch(/\[ 0, -1, 3\.14, … \]/);
    expect(text).toContain("[ true, false, null ]");
    expect(text).toContain("{ }");
    expect(text).toContain("[ ]");
  });

  test("an open container prints no bracket of its own", async ({ page }) => {
    await open(page, files.sample);
    const root = page.locator('.row[aria-expanded="true"]').first();
    const text = ((await root.textContent()) ?? "").replace(/object \d+/, "");
    expect(text).not.toContain("{");
  });

  test("indent guides are painted across each row's own indentation", async ({ page }) => {
    await open(page, files.sample);
    await page.click("#expandBtn");
    const info = await page.evaluate(() => {
      const el = [...document.querySelectorAll<HTMLElement>(".row")].find(
        (r) => r.getAttribute("aria-level") === "3",
      )!;
      const cs = getComputedStyle(el);
      return { pad: cs.getPropertyValue("--pad").trim(), size: cs.backgroundSize };
    });
    expect(info.pad).toBe("32px");
    expect(info.size.startsWith("32px")).toBe(true);
  });
});

test.describe("the type ledger and a very wide row", () => {
  test("stays against the right edge however far you scroll sideways", async ({ page }) => {
    await open(page, files.search);
    await page.click("#expandBtn");

    const scrollable = await page.evaluate(() => {
      const s = document.getElementById("scroll")!;
      return s.scrollWidth - s.clientWidth;
    });
    expect(scrollable).toBeGreaterThan(100);

    /**
     * Two distances from the right of the frame: where the ledger's text sits,
     * and how much of the frame its paint fails to reach.
     *
     * The text keeps its --edge margin, that is the design. The paint has to
     * go all the way, because whatever it leaves uncovered is a slot the value
     * underneath shows through, which is exactly what it used to do.
     */
    const geo = async (): Promise<{ text: number; uncovered: number }> =>
      page.evaluate(() => {
        const s = document.getElementById("scroll")!.getBoundingClientRect();
        const row = [...document.querySelectorAll<HTMLElement>(".row")].find((r) =>
          (r.textContent ?? "").includes("seq"),
        )!;
        const ty = row.querySelector(".ty")!;
        const text = s.right - ty.getBoundingClientRect().right;
        const bleed = parseFloat(getComputedStyle(ty, "::after").width) || 0;
        return { text, uncovered: text - bleed };
      });

    for (const left of [0, 400, 1200, 999_999]) {
      await page.evaluate((x) => (document.getElementById("scroll")!.scrollLeft = x), left);
      await page.waitForTimeout(150);
      const at = await geo();
      expect(Math.abs(at.text - 12)).toBeLessThan(3);
      expect(at.uncovered).toBeLessThan(1);
    }
  });

  test("is opaque, so a long value cannot read through it", async ({ page }) => {
    await open(page, files.search);
    // the strip that closes the gap to the frame has to be as solid as the
    // ledger itself, which is the whole reason it inherits its background
    const bgs = await page.evaluate(() => {
      const ty = document.querySelector(".row .ty")!;
      return [
        getComputedStyle(ty).backgroundColor,
        getComputedStyle(ty, "::after").backgroundColor,
      ];
    });
    for (const bg of bgs) {
      expect(bg).not.toContain("rgba(0, 0, 0, 0)");
      expect(bg).not.toMatch(/,\s*0(\.\d+)?\)$/);
    }
    expect(bgs[0]).toBe(bgs[1]);
  });

  test("is excluded from selection in every engine", async ({ page }) => {
    await open(page, files.search);
    // Safari needs the -webkit- prefix; without it the ledger lands in a paste
    const styles = await page.evaluate(() => {
      const cs = (sel: string): string => {
        const s = getComputedStyle(document.querySelector(sel)!) as CSSStyleDeclaration & {
          webkitUserSelect?: string;
        };
        // The prefixed alias is the whole point of this test: without it
        // WebKit puts the ledger into a copied selection.
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        return s.userSelect || s.webkitUserSelect || "";
      };
      return { ledger: cs(".row .ty"), caret: cs(".row .tw") };
    });
    expect(styles.ledger).toBe("none");
    expect(styles.caret).toBe("none");
  });

  test("dragging across a row copies the data and not the annotation", async ({ page }) => {
    await open(page, files.search);
    const box = await page.locator(".row").filter({ hasText: "alpha:" }).first().boundingBox();
    expect(box).not.toBeNull();
    const y = box!.y + box!.height / 2;
    // start inside the text, not in the row's left padding
    await page.mouse.move(box!.x + 30, y);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width - 6, y, { steps: 12 });
    await page.mouse.up();
    const sel = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(sel).not.toContain("string 4");
  });
});

test.describe("view settings", () => {
  test("font size and indent change the tree and survive a reload", async ({ page }) => {
    await open(page, files.sample);
    const rowH = async (): Promise<number> =>
      page.evaluate(() => document.querySelector(".row")!.getBoundingClientRect().height);

    const before = await rowH();
    for (let i = 0; i < 4; i++) await page.click("#fontUp");
    await page.waitForTimeout(200);
    expect(await rowH()).toBeGreaterThan(before);
    await expect(page.locator("#fontVal")).toHaveText("17");

    for (let i = 0; i < 3; i++) await page.click("#indUp");
    await expect(page.locator("#indVal")).toHaveText("22");

    await page.reload();
    await expect(page.locator("#fontVal")).toHaveText("17");
    await expect(page.locator("#indVal")).toHaveText("22");
  });

  test("the steppers clamp at both ends", async ({ page }) => {
    await open(page, files.sample);
    for (let i = 0; i < 30; i++) await page.click("#fontUp");
    await expect(page.locator("#fontVal")).toHaveText("22");
    for (let i = 0; i < 40; i++) await page.click("#fontDown");
    await expect(page.locator("#fontVal")).toHaveText("9");
    for (let i = 0; i < 40; i++) await page.click("#indDown");
    await expect(page.locator("#indVal")).toHaveText("4");
  });

  test("row height stays uniform at every size", async ({ page }) => {
    await open(page, files.deep);
    await page.click("#expandBtn");
    for (const [btn, times] of [
      ["#fontDown", 20],
      ["#fontUp", 30],
    ] as const) {
      for (let i = 0; i < times; i++) await page.click(btn);
      await page.waitForTimeout(200);
      const heights = await page.evaluate(
        () =>
          new Set(
            [...document.querySelectorAll(".row")].map((r) =>
              Math.round(r.getBoundingClientRect().height),
            ),
          ).size,
      );
      expect(heights).toBe(1);
    }
  });
});

test.describe("expanding", () => {
  test("collapse all closes every level below the root", async ({ page }) => {
    await open(page, files.ndjson);
    await page.click("#collapseBtn");
    await page.waitForTimeout(300);
    const maxLevel = await page.evaluate(() =>
      Math.max(
        ...[...document.querySelectorAll(".row")].map((r) => Number(r.getAttribute("aria-level"))),
      ),
    );
    expect(maxLevel).toBe(2);
    expect(await rowCount(page)).toBe(501);
  });

  test("expand all opens everything", async ({ page }) => {
    await open(page, files.ndjson);
    await page.click("#expandBtn");
    await page.waitForTimeout(400);
    expect(await rowCount(page)).toBe(1501);
  });

  test("alt+click opens a whole subtree even when the node is already open", async ({ page }) => {
    await open(page, files.records);
    const before = await rowCount(page);
    // records, not features: features holds two strings and is already open,
    // so opening its subtree would be a no-op and prove nothing
    await page
      .locator(".row")
      .filter({ hasText: "records:" })
      .locator(".tw")
      .click({
        modifiers: ["Alt"],
      });
    await expect.poll(() => rowCount(page), { timeout: 15_000 }).toBeGreaterThan(before);
  });

  test("expanding never blanks the tree into placeholders", async ({ page }) => {
    await open(page, files.ndjson);
    await page.evaluate(() => {
      (window as unknown as { __ph: number[] }).__ph = [];
      const rows = document.getElementById("rows")!;
      new MutationObserver(() => {
        (window as unknown as { __ph: number[] }).__ph.push(
          rows.querySelectorAll(".row.ph").length,
        );
      }).observe(rows, { childList: true });
    });
    await page.locator('.row[aria-level="2"] .tw').first().click();
    await page.waitForTimeout(800);
    const frames = await page.evaluate(() => (window as unknown as { __ph: number[] }).__ph);
    expect(frames.length).toBeGreaterThan(0);
    expect(Math.max(...frames)).toBe(0);
  });
});
