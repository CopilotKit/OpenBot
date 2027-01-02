import { inflateSync } from "node:zlib";

/**
 * A PNG's pixels, from the file's own bytes: what a browser's screenshot shows, read without a
 * library. Eight bits a channel, RGB or RGBA, every row filter.
 */
export function pngPixels(png: Buffer) {
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  if (!png.subarray(0, 8).equals(signature)) throw new Error("not a PNG");
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (png.readUInt8(24) !== 8) throw new Error("a PNG of other than 8 bits");
  const colorType = png.readUInt8(25);
  const channels = { 2: 3, 6: 4 }[colorType];
  if (!channels) throw new Error(`a PNG of color type ${colorType}`);
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT")
      data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] as number;
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x] as number;
      const left =
        x >= channels ? (rows[y * stride + x - channels] as number) : 0;
      const up = y > 0 ? (rows[(y - 1) * stride + x] as number) : 0;
      const corner =
        x >= channels && y > 0
          ? (rows[(y - 1) * stride + x - channels] as number)
          : 0;
      const guess = left + up - corner;
      const paeth =
        Math.abs(guess - left) <= Math.abs(guess - up) &&
        Math.abs(guess - left) <= Math.abs(guess - corner)
          ? left
          : Math.abs(guess - up) <= Math.abs(guess - corner)
            ? up
            : corner;
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter];
      if (predicted === undefined) throw new Error(`PNG filter ${filter}`);
      rows[y * stride + x] = (value + predicted) & 0xff;
    }
  }
  /** A pixel's lightness, 0 to 255 (Rec. 709 weights). */
  const lightness = (x: number, y: number) => {
    const at = (y * width + x) * channels;
    const [r, g, b] = [rows[at], rows[at + 1], rows[at + 2]] as number[];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  return { width, height, lightness };
}
