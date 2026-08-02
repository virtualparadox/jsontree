import { expect, test } from "@playwright/test";
import { files } from "./fixtures";
import { fresh, open, rowCount, search, setSearch } from "./helpers";

test.beforeEach(async ({ page }) => fresh(page));

test.describe("scope", () => {
  test("keys only, values only, both", async ({ page }) => {
    await open(page, files.search);
    await setSearch(page, { keys: true, values: false, regex: false, caseSens: false });
    expect(await search(page, "alpha")).toBe("1");
    await setSearch(page, { keys: false, values: true });
    expect(await search(page, "alpha")).toBe("4");
    await setSearch(page, { keys: true, values: true });
    expect(await search(page, "alpha")).toBe("5");
  });

  test("the last scope on refuses to switch off", async ({ page }) => {
    await open(page, files.search);
    await setSearch(page, { keys: true, values: false });
    await page.click("#optKey");
    await expect(page.locator("#optKey")).toHaveAttribute("aria-pressed", "true");
  });

  test("the placeholder says which scope is live", async ({ page }) => {
    await open(page, files.search);
    await setSearch(page, { keys: true, values: true });
    await expect(page.locator("#q")).toHaveAttribute("placeholder", /keys and values/);
    await setSearch(page, { keys: false, values: true });
    await expect(page.locator("#q")).toHaveAttribute("placeholder", /Search values/);
  });
});

test.describe("mode", () => {
  test("case sensitivity", async ({ page }) => {
    await open(page, files.search);
    await setSearch(page, { keys: true, values: true, regex: false, caseSens: false });
    expect(await search(page, "alpha")).toBe("5");
    await setSearch(page, { caseSens: true });
    expect(await search(page, "alpha")).toBe("3");
  });

  test("regular expressions, with and without case", async ({ page }) => {
    await open(page, files.search);
    await setSearch(page, { keys: true, values: true, regex: true, caseSens: false });
    expect(await search(page, "^a")).toBe("6");
    await setSearch(page, { caseSens: true });
    expect(await search(page, "^A")).toBe("3");
  });

  test("a pattern that will not compile says so", async ({ page }) => {
    await open(page, files.search);
    await setSearch(page, { regex: true });
    expect(await search(page, "[")).toBe("bad pattern");
    await expect(page.locator("#q")).toHaveClass(/bad/);
    expect(await page.locator(".row").count()).toBeGreaterThan(0);
  });

  test("literal mode treats a pattern as text", async ({ page }) => {
    await open(page, files.search);
    await setSearch(page, { keys: true, values: true, regex: false, caseSens: false });
    expect(await search(page, "^a")).toBe("none");
  });

  test("the settings survive a reload", async ({ page }) => {
    await open(page, files.search);
    await setSearch(page, { regex: true, caseSens: true });
    await page.reload();
    await expect(page.locator("#optRe")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#optCase")).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("walking the matches", () => {
  test("next and previous follow the document, not the search order", async ({ page }) => {
    await open(page, files.order);
    await setSearch(page, { keys: true, values: true, regex: false, caseSens: false });
    expect(await search(page, "_x")).toBe("6");

    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      await page.click("#nextHit");
      await page.waitForTimeout(250);
      seen.push((await page.locator("#statusPath").textContent()) ?? "");
    }
    expect(seen).toEqual([
      "$.k1_x",
      "$.k1_x.k2_x",
      "$.k1_x.other",
      "$.k3_x",
      "$.k3_x[0].k4_x",
      "$.k5_x",
    ]);

    await page.click("#nextHit");
    await page.waitForTimeout(250);
    expect(await page.locator("#statusPath").textContent()).toBe("$.k1_x");

    await page.click("#prevHit");
    await page.waitForTimeout(250);
    expect(await page.locator("#statusPath").textContent()).toBe("$.k5_x");
  });

  test("a row matching on both key and value is one stop, not two", async ({ page }) => {
    await open(page, files.order);
    await setSearch(page, { keys: true, values: true });
    // k2_x matches as a key and its value val_x matches too
    expect(await search(page, "_x")).toBe("6");
  });
});

test.describe("highlighting", () => {
  test("follows the scope", async ({ page }) => {
    await open(page, files.search);
    await page.click("#expandBtn");
    await setSearch(page, { keys: true, values: false, regex: false, caseSens: false });
    await search(page, "alpha");
    expect(await page.locator(".k .mk").count()).toBeGreaterThan(0);
    expect(await page.locator("[class^=v-] .mk").count()).toBe(0);

    await setSearch(page, { keys: false, values: true });
    await search(page, "alpha");
    expect(await page.locator("[class^=v-] .mk").count()).toBeGreaterThan(0);
    expect(await page.locator(".k .mk").count()).toBe(0);
  });
});

test.describe("results grouped by shape", () => {
  test("64 hits across one list read as one shape", async ({ page }) => {
    await open(page, files.records);
    await setSearch(page, { keys: true, values: false, regex: false, caseSens: false });
    await search(page, "gene");
    const groups = page.locator(".hitGroup");
    expect(await groups.count()).toBeGreaterThan(0);
    await expect(groups.first().locator(".pat")).toHaveText("$.records[*].gene");
    await expect(groups.first().locator(".n")).toHaveText("64");
  });

  test("clicking a group jumps to its first match", async ({ page }) => {
    await open(page, files.records);
    await setSearch(page, { keys: true, values: true, regex: false, caseSens: false });
    await search(page, "gene");
    await page.locator(".hitGroup").first().click();
    await page.waitForTimeout(400);
    expect(await page.locator("#statusPath").textContent()).toContain(".gene");
  });

  test("the list empties when the search does", async ({ page }) => {
    await open(page, files.records);
    await search(page, "gene");
    expect(await page.locator(".hitGroup").count()).toBeGreaterThan(0);
    await search(page, "");
    expect(await page.locator(".hitGroup").count()).toBe(0);
  });
});

test.describe("filter", () => {
  test("matches only narrows the tree and every leaf left is a match", async ({ page }) => {
    await open(page, files.ndjson);
    await setSearch(page, { keys: true, values: true, regex: false, caseSens: false });
    await search(page, "row_1");
    const all = await rowCount(page);
    await page.click("#filterBtn");
    await page.waitForTimeout(600);
    expect(await rowCount(page)).toBeLessThan(all);
    const leaves = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".row")]
        .filter((r) => r.querySelector(".tw.leaf"))
        .map((r) => r.textContent ?? ""),
    );
    expect(leaves.length).toBeGreaterThan(0);
    for (const l of leaves) expect(l).toContain("row_1");
  });
});
