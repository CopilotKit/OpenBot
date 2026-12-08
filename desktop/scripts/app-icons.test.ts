/**
 * OpenBot Desktop's icon sits on macOS's grid, and fills the canvas everywhere else.
 *
 * The design draws the icon as a rounded square across its whole 1024px canvas. macOS shows an
 * icon as that square 824px across with 100px clear around it, as every other icon in the Dock is
 * drawn, and `tauri icon` adds no margin of its own: an `icon.icns` made straight from `icon.png`
 * is about a quarter bigger than its neighbours in the Dock. Windows and Linux add no shape and
 * no margin, so `icon.ico` and the PNGs keep the whole canvas. src-tauri/icons/generate.ts writes
 * them; these hold every file `bundle.icon` names to that.
 *
 * Plain file reads only, so it runs on any runner.
 */
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

const tauri = join(import.meta.dir, "..", "src-tauri");
const config = JSON.parse(
  readFileSync(join(tauri, "tauri.conf.json"), "utf8"),
) as { bundle: { icon: string[] } };

/** An 8-bit RGBA PNG's width, height and alpha at a point. */
function decodePng(png: Buffer) {
  expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  expect([png.readUInt8(24), png.readUInt8(25)]).toEqual([8, 6]);
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT")
      data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] as number;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? (rows[y * stride + x - 4] as number) : 0;
      const up = y > 0 ? (rows[(y - 1) * stride + x] as number) : 0;
      const corner =
        x >= 4 && y > 0 ? (rows[(y - 1) * stride + x - 4] as number) : 0;
      const guess = left + up - corner;
      const paeth =
        Math.abs(guess - left) <= Math.abs(guess - up) &&
        Math.abs(guess - left) <= Math.abs(guess - corner)
          ? left
          : Math.abs(guess - up) <= Math.abs(guess - corner)
            ? up
            : corner;
      const predicted = [0, left, up, (left + up) >> 1, paeth][
        filter
      ] as number;
      rows[y * stride + x] =
        ((raw[y * (stride + 1) + 1 + x] as number) + predicted) & 0xff;
    }
  }
  return {
    width,
    height,
    alpha: (x: number, y: number) => rows[y * stride + x * 4 + 3] as number,
  };
}

/** The PNG an `.icns` holds for a type, such as `ic10`, its 1024px image. */
function icnsImage(icns: Buffer, type: string): Buffer {
  expect(icns.toString("ascii", 0, 4)).toBe("icns");
  for (let at = 8; at < icns.length; ) {
    const length = icns.readUInt32BE(at + 4);
    if (icns.toString("ascii", at, at + 4) === type)
      return icns.subarray(at + 8, at + length);
    at += length;
  }
  throw new Error(`no ${type} image in the icns`);
}

/** The PNG frames an `.ico` holds, by size. */
function icoImages(ico: Buffer): Map<number, Buffer> {
  expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);
  const images = new Map<number, Buffer>();
  for (let entry = 0; entry < ico.readUInt16LE(4); entry++) {
    const at = 6 + entry * 16;
    const length = ico.readUInt32LE(at + 8);
    const offset = ico.readUInt32LE(at + 12);
    images.set(ico.readUInt8(at) || 256, ico.subarray(offset, offset + length));
  }
  return images;
}

/** The square is drawn halfway along each edge, `inset` pixels in, and clear in the corners. */
function expectSquare(png: Buffer, inset: number) {
  const image = decodePng(png);
  const size = image.width;
  const middle = size >> 1;
  const last = size - 1 - inset;
  for (const [x, y] of [
    [inset, middle],
    [last, middle],
    [middle, inset],
    [middle, last],
  ] as const)
    expect(image.alpha(x, y)).toBeGreaterThan(200);
  expect(image.alpha(0, 0)).toBe(0);
  expect(image.alpha(size - 1, size - 1)).toBe(0);
  return image;
}

test("every icon bundle.icon names is there, each PNG at the size its name gives", () => {
  for (const file of config.bundle.icon) {
    const path = join(tauri, file);
    expect(existsSync(path)).toBe(true);
    const named = /(\d+)x(\d+)(@2x)?\.png$/.exec(file);
    if (!named) continue;
    const size = Number(named[1]) * (named[3] ? 2 : 1);
    const image = decodePng(readFileSync(path));
    expect([image.width, image.height]).toEqual([size, size]);
  }
});

test("the macOS icon is the 824px square with 100px clear around it", () => {
  const icns = readFileSync(join(tauri, "icons", "icon.icns"));
  const image = expectSquare(icnsImage(icns, "ic10"), 101);
  expect([image.width, image.height]).toEqual([1024, 1024]);
  for (const at of [99, 924]) {
    expect(image.alpha(at, 512)).toBe(0);
    expect(image.alpha(512, at)).toBe(0);
  }
});

test("the Windows and Linux icons fill their canvas", () => {
  for (const file of config.bundle.icon.filter((file) => file.endsWith(".png")))
    expectSquare(readFileSync(join(tauri, file)), 1);
  const ico = icoImages(readFileSync(join(tauri, "icons", "icon.ico")));
  for (const size of [32, 48, 256]) expectSquare(ico.get(size) as Buffer, 1);
});
