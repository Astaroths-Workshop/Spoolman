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
    { packaging: "refill", weight: 1000, price: 16.99, currency: "EUR", available, url: `https://store.example/${code}r` },
    { packaging: "spool", weight: 1000, price: 19.99, currency: "EUR", available, url: `https://store.example/${code}s` },
  ],
});

const catalog = {
  enabled: true,
  pending: 0,
  products: [
    {
      slug: "pla-basic-filament",
      name: "PLA Basic",
      url: "https://store.example/pla-basic",
      fetched: "2027-01-01T12:00:00Z",
      colors: [color("99001", "Test Green", true), color("99002", "Test Red", false)],
    },
  ],
};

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

test("wanted colors become a list and can be reset", async ({ page }) => {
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

  await page.reload();
  await expect(count).toHaveValue("2");
  await expect(create).toHaveText("Create list (15)");

  // One less than one, or an empty field, is "no thanks".
  await green.getByRole("button", { name: "One less" }).first().click();
  await green.getByRole("button", { name: "One less" }).first().click();
  await expect(green.getByRole("textbox")).toHaveCount(1);

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.locator(".wish, .list, .wishbar")).toHaveCount(0);
  await page.reload();
  await expect(red.getByRole("button", { name: /^Add .*Refill/ })).toBeVisible();
});
