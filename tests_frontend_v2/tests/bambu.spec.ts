import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { navTab, onlyVisible, openApp } from "./helpers";

/**
 * The page joining the Bambu Lab store's range with the user's stock. The store's
 * data is always faked here: the tests must not depend on, or bother, the real one.
 */

const API_BASE =
  process.env.SPOOLMAN_API_URL ?? `${process.env.SPOOLMAN_BASE_URL ?? "http://localhost:8001"}/api/v1`;

const color = (code: string, name: string, available: boolean) => ({
  code,
  name,
  material: "PLA",
  external_name: name,
  external_ids: [`test_pla_${code}`],
  color_hexes: ["00AE42"],
  variants: [
    { packaging: "refill", weight: 1000, price: 16.99, currency: "EUR", available, url: `https://store.example/p?id=${code}1` },
    { packaging: "spool", weight: 1000, price: 19.99, currency: "EUR", available, url: `https://store.example/p?id=${code}2` },
  ],
});

const catalog = {
  enabled: true,
  pending: 0,
  products: [
    {
      slug: "pla-basic-filament",
      name: "PLA Basic",
      product_id: "77",
      url: "https://store.example/pla-basic",
      fetched: "2027-01-01T12:00:00Z",
      colors: [color("99001", "Test Green", true), color("99002", "Test Red", false)],
    },
  ],
};

const wishlist = `${API_BASE}/setting/bambu_wishlist`;
const orders = `${API_BASE}/setting/bambu_orders`;

// The lists are on the server, so they would show up in the next test.
test.afterEach(async ({ request }) => {
  const headers = { "content-type": "application/json" };
  for (const list of [wishlist, orders])
    expect((await request.post(list, { headers, data: '"{}"' })).ok()).toBeTruthy();
});

async function fakeStore(page: Page): Promise<void> {
  await page.route("**/api/v1/bambu-store", (route) => route.fulfill({ json: catalog }));
  await page.route("**/api/v1/info", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), bambu_store_enabled: true } });
  });
}

test("the tab is only there when the store is turned on", async ({ page }) => {
  await openApp(page);
  await expect(onlyVisible(page.getByRole("link", { name: "Labels", exact: true }))).toBeVisible();
  await expect(page.getByRole("link", { name: "Bambu", exact: true })).toHaveCount(0);

  await fakeStore(page);
  await page.reload();
  await navTab(page, "Bambu", "Bambu Lab range | Spoolman");
  await expect(page.locator(".tile")).toHaveCount(2);
});

test("the top bar fits next to the additional tab", async ({ page }) => {
  await fakeStore(page);
  await page.goto("/bambu");
  const add = onlyVisible(page.locator("header").getByRole("button", { name: "Add spools" }));
  for (const width of [1280, 1100, 870]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(add).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("shows the stock of a color, updates it live and filters by it", async ({ page, request }) => {
  const post = async (path: string, data: object): Promise<number> => {
    const response = await request.post(`${API_BASE}/${path}`, { data });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).id;
  };
  const vendor = await post("vendor", { name: "Bambu Lab" });
  const filament = await post("filament", {
    name: "Test Green",
    material: "PLA",
    vendor_id: vendor,
    external_id: "test_pla_99001",
    weight: 1000,
    density: 1.24,
    diameter: 1.75,
  });
  const spools = [await post("spool", { filament_id: filament, used_weight: 250, location: "Shelf" })];

  try {
    await fakeStore(page);
    await page.goto("/bambu");
    const green = page.locator(".tile", { hasText: "99001" });
    const red = page.locator(".tile", { hasText: "99002" });
    await expect(green).toContainText("750 g · 1 spool");
    await expect(green).toContainText("Shelf: 1");
    await expect(green).toContainText("€16.99");
    await expect(red).toContainText("none");
    await expect(red).toContainText("sold out");

    spools.push(await post("spool", { filament_id: filament, location: "Shelf" }));
    await expect(green).toContainText("1.7 kg · 2 spools");

    await page.getByRole("switch", { name: "In stock at home" }).click();
    await expect(red).toHaveCount(0);
    await expect(green).toBeVisible();

    await green.locator(".stock").click();
    await expect(page).toHaveURL(new RegExp(`sel=filament:${filament}$`));
  } finally {
    // Leave the shared database as the other specs expect it.
    for (const id of spools) await request.delete(`${API_BASE}/spool/${id}`);
    await request.delete(`${API_BASE}/filament/${filament}`);
    await request.delete(`${API_BASE}/vendor/${vendor}`);
  }
});

test("a filament is marked for reordering below its own limit", async ({ page, request }) => {
  const post = async (path: string, data: object): Promise<number> => {
    const response = await request.post(`${API_BASE}/${path}`, { data });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).id;
  };
  const limit = async (id: number) => (await (await request.get(`${API_BASE}/filament/${id}`)).json()).extra;
  const vendor = await post("vendor", { name: "Bambu Lab" });
  const filament = await post("filament", {
    name: "Test Green",
    material: "PLA",
    vendor_id: vendor,
    external_id: "test_pla_99001",
    weight: 1000,
    density: 1.24,
    diameter: 1.75,
  });
  const spool = await post("spool", { filament_id: filament });

  try {
    await fakeStore(page);
    await page.goto("/bambu");
    const green = page.locator(".tile", { hasText: "99001" });
    await expect(green).toContainText("1 kg · 1 spool");
    await expect(green).not.toContainText("reorder");

    // The first limit also defines the field it is kept in.
    await green.locator(".stock").click();
    const field = page.getByRole("textbox", { name: "Reorder below" });
    await field.fill("2500");
    await field.press("Tab");
    await expect.poll(() => limit(filament)).toEqual({ reorder_below: "2500" });
    await expect(page.locator(".insp .reorder")).toBeVisible();

    await page.goto("/bambu");
    await expect(green).toContainText("reorder");
    await page.getByRole("switch", { name: "To reorder" }).click();
    await expect(page.locator(".tile")).toHaveCount(1);

    // Without a limit of its own, a full spool is enough again.
    await green.locator(".low").click();
    await field.fill("");
    await field.press("Tab");
    await expect.poll(() => limit(filament)).toEqual({});
    await expect(page.locator(".insp .reorder")).toHaveCount(0);
  } finally {
    // Leave the shared database as the other specs expect it.
    await request.delete(`${API_BASE}/spool/${spool}`);
    await request.delete(`${API_BASE}/filament/${filament}`);
    await request.delete(`${API_BASE}/vendor/${vendor}`);
    await request.delete(`${API_BASE}/field/filament/reorder_below`);
  }
});

test("wanted colors become a list and can be reset", async ({ page, request }) => {
  // Shown at once but saved a moment later, so reloading too early would lose the last change.
  const stored = async () => Object.values(JSON.parse((await (await request.get(wishlist)).json()).value));
  await fakeStore(page);
  await page.goto("/bambu");
  const green = page.locator(".tile", { hasText: "99001" });
  const red = page.locator(".tile", { hasText: "99002" });
  const create = page.getByRole("button", { name: /^Create list/ });
  await expect(green).toBeVisible();
  await expect(create).toHaveCount(0);

  await green.getByRole("button", { name: /^Add .*Refill/ }).click();
  const count = green.getByRole("textbox").first();
  await expect(count).toHaveValue("1");
  await green.getByRole("button", { name: "One more" }).click();
  await expect(count).toHaveValue("2");

  // Refill and spool are counted apart.
  await green.getByRole("button", { name: /^Add .*With spool/ }).click();
  await expect(green.getByRole("textbox")).toHaveCount(2);
  // Marked as wanted, which is not the same as being in stock.
  await expect(green.locator(".badge")).toHaveText("Wish list: 3");
  await expect(green).toHaveClass(/wanted/);
  await expect(green).not.toHaveClass(/owned/);
  await expect(red.locator(".badge")).toHaveCount(0);

  await red.getByRole("button", { name: /^Add .*Refill/ }).click();
  // Emptying the field to type another number must not take it away.
  await red.getByRole("textbox").fill("");
  await expect(red.getByRole("textbox")).toHaveValue("");
  await red.getByRole("textbox").fill("12");

  // Filters narrow the tiles, not the list.
  await page.getByPlaceholder(/Search/).last().fill("Green");
  await expect(red).toHaveCount(0);
  await create.click();
  const rows = page.locator(".list tbody tr");
  await expect(rows).toHaveText([
    /PLA Basic\s*Test Green 99001\s*Refill\s*2/,
    /PLA Basic\s*Test Green 99001\s*With spool\s*1/,
    /PLA Basic\s*Test Red 99002\s*Refill\s*sold out\s*12/,
  ]);

  await expect.poll(stored).toEqual([2, 1, 12]);
  await page.reload();
  await expect(count).toHaveValue("2");
  await expect(create).toHaveText("Create list (15)");

  // One less than one, or an empty field, is "no thanks".
  await green.getByRole("button", { name: "One less" }).first().click();
  await green.getByRole("button", { name: "One less" }).first().click();
  await expect(green.getByRole("textbox")).toHaveCount(1);

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.locator(".wish, .badge, .list, .wishbar")).toHaveCount(0);
  await expect.poll(stored).toEqual([]);
  await page.reload();
  await expect(red.getByRole("button", { name: /^Add .*Refill/ })).toBeVisible();
});

test("one product can be read from the store again", async ({ page }) => {
  await fakeStore(page);
  let answer = () => {};
  const asked = new Promise<void>((resolve) => (answer = resolve));
  let fail = false;
  await page.route("**/api/v1/bambu-store/pla-basic-filament/refresh", async (route) => {
    if (fail) return route.fulfill({ status: 502, json: { message: "no" } });
    await asked;
    const updated = structuredClone(catalog);
    updated.products[0].colors[0].variants[0].price = 12.34;
    return route.fulfill({ json: updated });
  });
  await page.goto("/bambu");
  const green = page.locator(".tile", { hasText: "99001" });
  await expect(green).toContainText("€16.99");
  const button = page.getByRole("button", { name: "Read PLA Basic from the store again" });
  await button.click();
  await expect(button).toBeDisabled();
  answer();
  await expect(green).toContainText("€12.34");
  await expect(button).toBeEnabled();

  fail = true;
  await button.click();
  await expect(page.getByText("Could not read PLA Basic from the store.")).toBeVisible();
  await expect(green).toContainText("€12.34");
});

test("the bookmark puts the list into the store's cart", async ({ page, context }) => {
  // The store's page, reduced to what the bookmark uses: a module with the cart function.
  await context.route("https://store.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<script>
        window.added = JSON.parse(sessionStorage.added ?? "[]");
        const add = async (items, gifts, pageType) => {
          "/mall-order/v1/cart/add";
          if (items[0].productSkuId === "990012") throw new Error("limit reached");
          window.added.push([items, gifts, pageType]);
          sessionStorage.added = JSON.stringify(window.added);
          return { status: 0 };
        };
        const load = () => ({ add });
        load.m = { 5: '"/mall-order/v1/cart/add"' };
        window.webpackChunk_N_E = { push: ([, , run]) => run(load) };
      </script>`,
    })
  );
  await fakeStore(page);
  await page.goto("/bambu");
  const green = page.locator(".tile", { hasText: "99001" });
  await green.getByRole("button", { name: /^Add .*Refill/ }).click();
  await green.getByRole("button", { name: "One more" }).click();
  await green.getByRole("button", { name: /^Add .*With spool/ }).click();
  await page.locator(".tile", { hasText: "99002" }).getByRole("button", { name: /^Add .*Refill/ }).click();
  await page.getByRole("button", { name: /^Create list/ }).click();
  await expect(page.locator(".list")).toContainText("Left out: 1");

  await page.getByText("Set up the cart bookmark").click();
  const href = await page.getByRole("link", { name: "List to Bambu cart" }).getAttribute("href");
  const code = decodeURIComponent(href!.replace("javascript:", ""));
  const [store] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("button", { name: "Open in store (3)" }).click(),
  ]);
  await store.waitForLoadState();
  const messages: string[] = [];
  store.on("dialog", (dialog) => {
    messages.push(dialog.message());
    void dialog.accept();
  });
  await store.evaluate((text) => void (0, eval)(text), code);
  await store.waitForURL("https://store.example/cart");
  expect(await store.evaluate("window.added")).toEqual([
    [[{ quantity: 2, productSkuId: "990011", productId: "77", subItems: [] }], [], 0],
  ]);
  expect(messages).toEqual(["Not put into the cart:\n1 × PLA Basic Test Green: limit reached"]);

  // Without a list, nothing is added and the page stays.
  await store.evaluate((text) => void (0, eval)(text), code);
  await expect.poll(() => messages.length).toBe(2);
  expect(messages[1]).toContain("No wish list found");
});

test("the wish list is the same on every device and keeps what both add", async ({ page, browser, request }) => {
  const stored = async () => JSON.parse((await (await request.get(wishlist)).json()).value);
  const refill = (code: string) => `https://store.example/p?id=${code}1`;
  // Kept by an earlier version in this browser only.
  await page.addInitScript((url) => {
    if (sessionStorage.moved) return;
    sessionStorage.moved = "1";
    localStorage.setItem("spoolman.bambuWishlist", JSON.stringify({ [url]: 3 }));
  }, refill("99001"));
  await fakeStore(page);
  await page.goto("/bambu");
  await expect.poll(stored).toEqual({ [refill("99001")]: 3 });
  await expect.poll(() => page.evaluate(() => localStorage.getItem("spoolman.bambuWishlist"))).toBeNull();

  const context = await browser.newContext();
  try {
    const phone = await context.newPage();
    await fakeStore(phone);
    await phone.goto("/bambu");
    const count = (on: Page, code: string) => on.locator(".tile", { hasText: code }).getByRole("textbox").first();
    await expect(count(phone, "99001")).toHaveValue("3");

    // Seen at once on the other device, and its own change doesn't undo it.
    await phone.locator(".tile", { hasText: "99002" }).getByRole("button", { name: /^Add .*Refill/ }).click();
    await expect(count(page, "99002")).toHaveValue("1");
    const more = page.locator(".tile", { hasText: "99001" }).getByRole("button", { name: "One more" });
    for (let i = 0; i < 5; i++) await more.click();
    await expect.poll(stored).toEqual({ [refill("99001")]: 8, [refill("99002")]: 1 });
    await expect(count(phone, "99001")).toHaveValue("8");

    await phone.getByRole("button", { name: "Reset" }).click();
    await expect(page.locator(".wish")).toHaveCount(0);
    expect(await stored()).toEqual({});
    await page.reload();
    await expect(page.locator(".tile")).toHaveCount(2);
    await expect(page.locator(".wish")).toHaveCount(0);

    // Not saved means not shown as if it were.
    await page.route("**/setting/bambu_wishlist", (route) =>
      route.request().method() === "POST" ? route.abort() : route.continue()
    );
    await page.locator(".tile", { hasText: "99001" }).getByRole("button", { name: /^Add .*Refill/ }).click();
    await expect(page.getByText("Could not save the wish list.")).toBeVisible();
    await expect(page.locator(".wish")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("products are sorted into groups that stay closed", async ({ page }) => {
  await fakeStore(page);
  const [basic] = catalog.products;
  const other = (slug: string, name: string, code: string) => ({ ...basic, slug, name, colors: [color(code, name, true)] });
  const products = [other("abs", "ABS", "99011"), other("pla-matte", "PLA Matte", "99012"), basic];
  await page.route("**/api/v1/bambu-store", (route) => route.fulfill({ json: { ...catalog, products } }));
  await page.goto("/bambu");

  const groups = page.locator(".fold");
  await expect(groups).toHaveText(["PLA Basic", "PLA Matte", "ABS"]);
  const tiles = page.locator(".tile");
  await expect(tiles).toHaveCount(4);
  const basicGroup = page.getByRole("button", { name: "PLA Basic", exact: true });
  await basicGroup.click();
  await expect(basicGroup).toHaveAttribute("aria-expanded", "false");
  await expect(tiles).toHaveCount(2);
  await page.getByRole("button", { name: "ABS", exact: true }).click();
  await expect(tiles).toHaveCount(1);

  await page.reload();
  await expect(groups).toHaveCount(3);
  await expect(tiles).toHaveCount(1);

  // A search also finds what is in a closed group, without opening it for good.
  const search = page.getByPlaceholder(/Search/).last();
  await search.fill("99011");
  await expect(tiles).toHaveText([/ABS/]);
  await search.fill("");
  await expect(tiles).toHaveCount(1);
  await basicGroup.click();
  await expect(tiles).toHaveCount(3);
});

test("a broken connection neither loses a wish nor reports a saved one as lost", async ({ page, request }) => {
  const stored = async () => Object.values(JSON.parse((await (await request.get(wishlist)).json()).value));
  await fakeStore(page);
  await page.goto("/bambu");
  const add = (code: string) =>
    page.locator(".tile", { hasText: code }).getByRole("button", { name: /^Add .*Refill/ }).click();
  await expect(page.locator(".tile")).toHaveCount(2);
  const errors = page.getByText("Could not save the wish list.");

  // The server saves, but its answer gets lost.
  let broken = "POST";
  await page.route("**/setting/bambu_wishlist", async (route) => {
    if (route.request().method() !== broken) return route.fallback();
    broken = "";
    await route.fetch();
    await route.abort();
  });
  const saved = () => page.waitForResponse((r) => r.request().method() === "POST" && r.ok());
  let again = saved();
  await add("99001");
  await again;
  expect(broken).toBe("");
  await expect(errors).toHaveCount(0);
  expect(await stored()).toEqual([1]);

  // The connection breaks before anything is sent.
  broken = "GET";
  again = saved();
  await add("99002");
  await again;
  await expect(errors).toHaveCount(0);
  await expect(page.locator(".wish")).toHaveCount(2);
  expect(await stored()).toEqual([1, 1]);
});

test("what is ordered leaves the wish list and is marked until it arrives", async ({ page, request }) => {
  const stored = async (list: string) => JSON.parse((await (await request.get(list)).json()).value);
  const refill = (code: string) => `https://store.example/p?id=${code}1`;
  await fakeStore(page);
  await page.goto("/bambu");
  const green = page.locator(".tile", { hasText: "99001" });
  const red = page.locator(".tile", { hasText: "99002" });
  await green.getByRole("button", { name: /^Add .*Refill/ }).click();
  await green.getByRole("button", { name: "One more" }).click();
  await red.getByRole("button", { name: /^Add .*Refill/ }).click();

  // Sold out can't have been bought, so it stays a wish.
  await page.getByRole("button", { name: /^Create list/ }).click();
  await page.getByRole("button", { name: "Mark as ordered (2)" }).click();
  // The wish goes a moment later, once the order is saved.
  await expect(green.locator(".badge")).toHaveText(["Ordered: 2"]);
  await expect(green).toHaveClass(/ordered/);
  await expect(red.locator(".badge")).toHaveText("Wish list: 1");
  await expect.poll(() => stored(orders)).toEqual({ [refill("99001")]: 2 });
  await expect.poll(() => stored(wishlist)).toEqual({ [refill("99002")]: 1 });

  // The same from the store's own text, which adds to what is already on its way.
  await page.getByText("Ordered (2)").click();
  const text = page.getByRole("textbox", { name: /^Paste/ });
  await text.fill("PLA Basic\nTest Red (99002) / Refill / 1 kg\nx 3\nNew (99003) / Refill / 1 kg\nx 1");
  await expect(page.getByText("Not found in the range: New (99003)")).toBeVisible();
  await page.getByRole("button", { name: "Add as ordered (3)" }).click();
  await expect(red.locator(".badge")).toHaveText(["Ordered: 3"]);
  await expect(text).toHaveValue("");
  await expect.poll(() => stored(wishlist)).toEqual({});

  // Counts can be corrected, down to not ordered at all.
  const row = page.locator(".orders tr", { hasText: "99001" });
  await row.getByRole("button", { name: "One less" }).click();
  await expect(green.locator(".badge")).toHaveText("Ordered: 1");
  await row.getByRole("button", { name: "One less" }).click();
  await expect(green.locator(".badge")).toHaveCount(0);
  await page.getByRole("switch", { name: "On order" }).click();
  await expect(green).toHaveCount(0);
  await expect(red).toBeVisible();
  await expect.poll(() => stored(orders)).toEqual({ [refill("99002")]: 3 });

  // The server takes arrived spools off; the page follows.
  await request.post(orders, {
    headers: { "content-type": "application/json" },
    data: JSON.stringify(JSON.stringify({ [refill("99002")]: 2 })),
  });
  await expect(red.locator(".badge")).toHaveText("Ordered: 2");
});

test("wishes stay when the order can't be saved", async ({ page }) => {
  await fakeStore(page);
  await page.goto("/bambu");
  const green = page.locator(".tile", { hasText: "99001" });
  await green.getByRole("button", { name: /^Add .*Refill/ }).click();
  await page.route("**/setting/bambu_orders", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue()
  );
  await page.getByRole("button", { name: /^Create list/ }).click();
  await page.getByRole("button", { name: "Mark as ordered (1)" }).click();
  await expect(page.getByText("Could not save the order.")).toBeVisible();
  await expect(green.locator(".badge")).toHaveText("Wish list: 1");
});
