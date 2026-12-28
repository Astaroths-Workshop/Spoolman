import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "./fixtures";
import { onlyVisible, openApp, unique } from "./helpers";

/**
 * Adding spools by the barcode on their box. Chromium's fake camera shows a real
 * EAN-13, so this covers the whole way from the picture to the spool.
 */

const API_BASE =
  process.env.SPOOLMAN_API_URL ?? `${process.env.SPOOLMAN_BASE_URL ?? "http://localhost:8001"}/api/v1`;

const EAN = "4006381333931";

/** The 95 modules of an EAN-13, "1" being a bar. */
function modules(ean: string): string {
  const L = "0001101 0011001 0010011 0111101 0100011 0110001 0101111 0111011 0110111 0001011".split(" ");
  const flip = (s: string) => s.replace(/./g, (c) => (c === "0" ? "1" : "0"));
  const R = L.map(flip);
  const G = R.map((s) => [...s].reverse().join(""));
  const parity = "LLLLLL LLGLGG LLGGLG LLGGGL LGLLGG LGGLLG LGGGLL LGLGLG LGLGGL LGGLGL".split(" ")[Number(ean[0])];
  const digits = [...ean].map(Number);
  const left = digits.slice(1, 7).map((d, i) => (parity[i] === "L" ? L : G)[d]);
  const right = digits.slice(7).map((d) => R[d]);
  return `101${left.join("")}01010${right.join("")}101`;
}

/** A one-frame video of the barcode on a light grey box, for Chromium's fake camera. */
function cameraShowing(ean: string): string {
  const [width, height, bar] = [1280, 720, 4];
  const luma = Buffer.alloc(width * height, 200);
  const code = modules(ean);
  const left = (width - code.length * bar) / 2;
  for (let y = 270; y < 450; y++)
    for (let x = 0; x < code.length * bar; x++)
      if (code[Math.floor(x / bar)] === "1") luma[y * width + left + x] = 40;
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
      `--use-file-for-fake-video-capture=${cameraShowing(EAN)}`,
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
    await expect(dialog.locator(".chosen")).toContainText(filamentName, { timeout: 15_000 });
    await expect(dialog.getByPlaceholder(/Shelf A/)).toHaveValue("Refills");
    await dialog.getByRole("button", { name: "Add 1 spool" }).click();
    await expect(dialog).toHaveCount(0);

    expect((await get(`filament/${filament}`)).article_number).toBe(`SKU-1 ${EAN}`);
    const spools = await get(`spool?filament.id=${filament}`);
    expect(spools.map((s: { location: string }) => s.location)).toEqual(["Refills", "Refills"]);

    // Picking another filament corrects a barcode that was put on the wrong one.
    await onlyVisible(page.getByRole("button", { name: "QR Code Scanner" })).click();
    await expect(dialog.locator(".chosen")).toContainText(filamentName, { timeout: 15_000 });
    await dialog.getByRole("button", { name: "change", exact: true }).click();
    await dialog.getByPlaceholder(/Search your catalog/).fill("BarcodeOther");
    await dialog.getByRole("button", { name: "BarcodeOther" }).first().click();
    await dialog.getByRole("button", { name: "Add 1 spool" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await get(`filament/${filament}`)).article_number).toBe("SKU-1");
    expect((await get(`filament/${other}`)).article_number).toBe(EAN);

    expect(foreign).toEqual([]);
  } finally {
    // Leave the shared database as the other specs expect it.
    for (const id of [filament, other]) {
      for (const spool of await get(`spool?filament.id=${id}`)) await request.delete(`${API_BASE}/spool/${spool.id}`);
      await request.delete(`${API_BASE}/filament/${id}`);
    }
    await request.delete(`${API_BASE}/vendor/${vendor}`);
  }
});
