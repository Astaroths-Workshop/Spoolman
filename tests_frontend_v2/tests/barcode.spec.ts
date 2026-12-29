import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "./fixtures";
import { onlyVisible, openApp, unique } from "./helpers";

/**
 * Adding spools by the barcode on their box. Chromium's fake camera shows the code
 * as Bambu Lab prints it, so this covers the whole way from the picture to the spool.
 */

const API_BASE =
  process.env.SPOOLMAN_API_URL ?? `${process.env.SPOOLMAN_BASE_URL ?? "http://localhost:8001"}/api/v1`;

const EAN = "6975337031178";

/** The EAN above as Code 128 ("1" being a bar), which is what Bambu Lab uses instead of EAN-13. */
const MODULES =
  "110100111001011001000011000010010101000110001011000010011011000110100111001101011110111011101001100111010111101100011101011";

/** The shelf "E2E", as printed by the page for shelf codes: a QR code, one number per row of modules. */
const SHELF = "E2E";
// prettier-ignore
const SHELF_CODE = [0x1fdf7f, 0x105941, 0x174f5d, 0x17505d, 0x174a5d, 0x104741, 0x1fd57f, 0x001b00, 0x16e74b, 0x079d5d, 0x00468a, 0x08aca3, 0x1f45c1, 0x001687, 0x1fd96c, 0x10549e, 0x174c48, 0x175812, 0x175cfc, 0x104410, 0x1fdcd6];

/**
 * A one-frame video of the barcode on a light grey box, for Chromium's fake camera. The code is as
 * small as on some boxes, so it is only readable if the scanner uses the camera's full resolution.
 */
function cameraShowing(code: string): string {
  const [width, height, bar] = [3840, 2160, 2];
  const luma = Buffer.alloc(width * height, 200);
  const left = (width - code.length * bar) / 2;
  for (let y = 1040; y < 1120; y++)
    for (let x = 0; x < code.length * bar; x++)
      if (code[Math.floor(x / bar)] === "1") luma[y * width + left + x] = 40;
  // The shelf's code hangs above the box, on white.
  const dot = 14;
  const size = SHELF_CODE.length;
  for (let y = -4 * dot; y < (size + 4) * dot; y++)
    for (let x = -4 * dot; x < (size + 4) * dot; x++) {
      const [row, column] = [Math.floor(y / dot), Math.floor(x / dot)];
      const dark = row >= 0 && row < size && column >= 0 && column < size && (SHELF_CODE[row] >> (size - 1 - column)) & 1;
      luma[(580 + y) * width + (width - size * dot) / 2 + x] = dark ? 30 : 235;
    }
  const file = join(mkdtempSync(join(tmpdir(), "spoolman-camera-")), "camera.y4m");
  writeFileSync(
    file,
    Buffer.concat([
      Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\nFRAME\n`),
      luma,
      Buffer.alloc((width * height) / 2, 128),
    ]),
  );
  return file;
}

test.use({
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-video-capture=${cameraShowing(MODULES)}`,
    ],
  },
});

test("a barcode is learned once and then finds its filament and location", async ({ page, request }) => {
  const post = async (path: string, data: object): Promise<number> => {
    const response = await request.post(`${API_BASE}/${path}`, { data });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).id;
  };
  const get = async (path: string) => (await request.get(`${API_BASE}/${path}`)).json();

  const vendorName = unique("BarcodeVendor");
  const filamentName = unique("BarcodeFilament");
  const vendor = await post("vendor", { name: vendorName });
  const product = { material: "PLA", vendor_id: vendor, weight: 1000, density: 1.24, diameter: 1.75 };
  const filament = await post("filament", { ...product, name: filamentName, article_number: "SKU-1" });
  const other = await post("filament", { ...product, name: unique("BarcodeOther") });

  const foreign: string[] = [];
  page.on("request", (r) => {
    if (/\.wasm/.test(r.url()) && new URL(r.url()).origin !== new URL(page.url()).origin) foreign.push(r.url());
  });

  // Like a phone, start with a small picture until more is asked for.
  await page.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) =>
      open({ video: { ...(c?.video as MediaTrackConstraints), width: { exact: 1280 }, height: { exact: 720 } } });
  });

  try {
    await openApp(page);
    const dialog = page.getByRole("dialog");

    // Unknown: the filament has to be picked, which stores the barcode on it.
    await onlyVisible(page.getByRole("button", { name: "QR Code Scanner" })).click();
    await expect(dialog).toContainText(`Barcode ${EAN} is new.`, { timeout: 15_000 });
    await dialog.getByPlaceholder(/Search your catalog/).fill(filamentName);
    await dialog.getByRole("button", { name: filamentName }).click();
    await dialog.getByPlaceholder(/Shelf A/).fill("Refills");

    // "Scan next" returns to the camera, where the same box is recognized now.
    await dialog.getByRole("button", { name: "Add & scan next" }).click();
    await expect.poll(async () => (await get(`spool?filament.id=${filament}`)).length).toBe(1);
    await expect(dialog.getByText("linked to the barcode")).toHaveCount(0);
    await expect(dialog.locator(".chosen")).toContainText(filamentName, { timeout: 15_000 });
    await expect(dialog.getByPlaceholder(/Shelf A/)).toHaveValue("Refills");

    // Its location is on the server, and putting one spool elsewhere doesn't change it.
    const links = async (id: number) => {
      const { barcode_locations } = (await get(`filament/${id}`)).extra;
      return barcode_locations && JSON.parse(JSON.parse(barcode_locations));
    };
    await dialog.getByPlaceholder(/Shelf A/).fill("Printer");
    await dialog.getByRole("button", { name: "Add 1 spool" }).click();
    await expect(dialog).toHaveCount(0);

    expect((await get(`filament/${filament}`)).article_number).toBe(`SKU-1 ${EAN}`);
    const spools = await get(`spool?filament.id=${filament}`);
    expect(spools.map((s: { location: string }) => s.location)).toEqual(["Refills", "Printer"]);
    expect(await links(filament)).toEqual({ [EAN]: "Refills" });

    // It is changed on the filament, which another device then follows.
    await page.goto(`/?sel=filament:${filament}`);
    await page.getByRole("combobox", { name: `Location of ${EAN}` }).fill("Shelf 2");
    await expect.poll(() => links(filament)).toEqual({ [EAN]: "Shelf 2" });
    await page.evaluate(() => localStorage.clear());
    await page.goto("/");

    // Picking another filament corrects a barcode that was put on the wrong one.
    await onlyVisible(page.getByRole("button", { name: "QR Code Scanner" })).click();
    await expect(dialog.locator(".chosen")).toContainText(filamentName, { timeout: 15_000 });
    await expect(dialog.getByPlaceholder(/Shelf A/)).toHaveValue("Shelf 2");
    await dialog.getByRole("button", { name: "change", exact: true }).click();
    await dialog.getByPlaceholder(/Search your catalog/).fill("BarcodeOther");
    await dialog.getByRole("button", { name: "BarcodeOther" }).first().click();
    await dialog.getByRole("button", { name: "Add 1 spool" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await get(`filament/${filament}`)).article_number).toBe("SKU-1");
    expect((await get(`filament/${other}`)).article_number).toBe(EAN);
    expect(await links(filament)).toBeUndefined();
    expect(await links(other)).toEqual({ [EAN]: "Shelf 2" });

    expect(foreign).toEqual([]);
  } finally {
    // Leave the shared database as the other specs expect it.
    for (const id of [filament, other]) {
      for (const spool of await get(`spool?filament.id=${id}`)) await request.delete(`${API_BASE}/spool/${spool.id}`);
      await request.delete(`${API_BASE}/filament/${id}`);
    }
    await request.delete(`${API_BASE}/vendor/${vendor}`);
    await request.delete(`${API_BASE}/field/filament/barcode_locations`);
  }
});

test("a barcode can be linked without adding a spool", async ({ page, request }) => {
  const name = unique("LinkFilament");
  const response = await request.post(`${API_BASE}/filament`, {
    data: { name, material: "PLA", weight: 1000, density: 1.24, diameter: 1.75 },
  });
  const url = `${API_BASE}/filament/${(await response.json()).id}`;
  const link = async () => {
    const { article_number, extra } = await (await request.get(url)).json();
    return [article_number, extra.barcode_locations && JSON.parse(JSON.parse(extra.barcode_locations))[EAN]];
  };

  try {
    await openApp(page);
    const dialog = page.getByRole("dialog");
    const scan = () => onlyVisible(page.getByRole("button", { name: "QR Code Scanner" })).click();
    const linkTo = async (location: string) => {
      await dialog.getByPlaceholder(/Shelf A/).fill(location);
      await dialog.getByRole("button", { name: "Only link the barcode" }).click();
      await expect(dialog).toHaveCount(0);
    };

    await scan();
    await dialog.getByPlaceholder(/Search your catalog/).fill(name, { timeout: 15_000 });
    await dialog.getByRole("button", { name }).click();
    await linkTo("Refills");
    expect(await link()).toEqual([EAN, "Refills"]);

    // Done again it replaces the location, and an empty one removes it.
    for (const [before, after] of [["Refills", "Spools"], ["Spools", ""]]) {
      await scan();
      await expect(dialog.getByPlaceholder(/Shelf A/)).toHaveValue(before, { timeout: 15_000 });
      await linkTo(after);
      expect(await link()).toEqual([EAN, after || undefined]);
    }
    expect(await (await request.get(`${API_BASE}/spool?filament.id=${url.split("/").pop()}`)).json()).toEqual([]);
  } finally {
    await request.delete(url);
    await request.delete(`${API_BASE}/field/filament/barcode_locations`);
  }
});

test("a scanned box moves to a tapped or scanned shelf", async ({ page, request }) => {
  const post = async (path: string, data: object): Promise<number> => {
    const response = await request.post(`${API_BASE}/${path}`, { data });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).id;
  };
  const location = async (id: number) => (await (await request.get(`${API_BASE}/spool/${id}`)).json()).location;

  const filament = await post("filament", {
    name: unique("MoveFilament"),
    material: "PLA",
    weight: 1000,
    density: 1.24,
    diameter: 1.75,
    article_number: EAN,
  });
  const [first, second] = [
    await post("spool", { filament_id: filament, location: SHELF }),
    await post("spool", { filament_id: filament, location: SHELF }),
  ];
  const elsewhere = unique("Printer");
  const other = await post("spool", { filament_id: filament, location: elsewhere, used_weight: 400 });

  try {
    await openApp(page);
    const dialog = page.getByRole("dialog");
    const openMove = async () => {
      await onlyVisible(page.getByRole("button", { name: "QR Code Scanner" })).click();
      await dialog.getByRole("button", { name: "Move", exact: true }).click();
    };

    // The box already lies on the scanned shelf, so nothing happens until another place is tapped.
    await openMove();
    const from = dialog.getByRole("button", { name: `${SHELF} (2)` });
    await expect(from).toBeVisible({ timeout: 15_000 });
    await from.click();
    await expect(from).toHaveAttribute("aria-pressed", "true");
    await dialog.getByRole("button", { name: elsewhere, exact: true }).click();
    await expect(dialog).toContainText(`${SHELF} → ${elsewhere}`);
    expect(await location(first)).toBe(elsewhere);

    // Box and shelf are still in view, but the next box must not follow.
    await page.waitForTimeout(2500);
    expect(await location(second)).toBe(SHELF);
    await dialog.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => location(first)).toBe(SHELF);

    // With all of them elsewhere, the scanned shelf is where the box goes: one, and the unopened first.
    for (const id of [first, second]) await request.patch(`${API_BASE}/spool/${id}`, { data: { location: elsewhere } });
    await dialog.getByRole("button", { name: "Close" }).click();
    await openMove();
    await expect(dialog).toContainText(`${elsewhere} → ${SHELF}`, { timeout: 15_000 });
    await page.waitForTimeout(2500);
    expect([await location(first), await location(second), await location(other)]).toEqual([SHELF, elsewhere, elsewhere]);
  } finally {
    for (const id of [first, second, other]) await request.delete(`${API_BASE}/spool/${id}`);
    await request.delete(`${API_BASE}/filament/${filament}`);
  }
});

test("shelf codes are offered for every location and a new one", async ({ page, request }) => {
  const filament = await request.post(`${API_BASE}/filament`, { data: { density: 1.24, diameter: 1.75 } });
  const filamentId = (await filament.json()).id;
  const name = unique("Büro / Regal");
  const spool = await request.post(`${API_BASE}/spool`, { data: { filament_id: filamentId, location: name } });
  try {
    await page.goto("/shelves");
    const code = (l: string) => page.getByRole("img", { name: `WEB+SPOOLMAN:L-${encodeURIComponent(l)}` });
    await expect(code(name)).toBeVisible();
    await page.getByRole("textbox", { name: "Another location" }).fill("Attic");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(code("Attic")).toBeVisible();

    // Only the codes are printed, without those switched off.
    await page.getByRole("checkbox", { name: "Attic" }).uncheck();
    await page.emulateMedia({ media: "print" });
    await expect(code(name)).toBeVisible();
    await expect(code("Attic")).toBeHidden();
    await expect(page.getByRole("heading", { name: "Shelf codes" })).toBeHidden();
  } finally {
    await request.delete(`${API_BASE}/spool/${(await spool.json()).id}`);
    await request.delete(`${API_BASE}/filament/${filamentId}`);
  }
});
