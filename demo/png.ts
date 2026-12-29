import { crc32, deflateSync } from "node:zlib";

type Color = [number, number, number];
const W = 960;
const H = 600;

const INKS: Color[] = [[234, 88, 12], [37, 99, 235], [22, 163, 74], [147, 51, 234], [219, 39, 119], [13, 148, 136]];

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
  return out;
}

// Draws a plain picture of an app screen: a side bar, cards and a bar chart.
export function screenshot(seed: number): Buffer {
  const ink = INKS[seed % INKS.length];
  const dark = seed % 3 === 1;
  const paper: Color = dark ? [24, 24, 27] : [250, 250, 249];
  const line: Color = dark ? [52, 52, 58] : [226, 226, 223];
  const card: Color = dark ? [34, 34, 39] : [255, 255, 255];
  const soft: Color = dark ? [90, 90, 98] : [190, 190, 186];
  const px = Buffer.alloc(W * H * 3);
  const box = (x: number, y: number, w: number, h: number, c: Color) => {
    for (let j = Math.max(0, y); j < Math.min(H, y + h); j++) {
      for (let i = Math.max(0, x); i < Math.min(W, x + w); i++) px.set(c, (j * W + i) * 3);
    }
  };
  const framed = (x: number, y: number, w: number, h: number) => (box(x, y, w, h, line), box(x + 1, y + 1, w - 2, h - 2, card));
  box(0, 0, W, H, paper);
  box(200, 0, 1, H, line);
  box(24, 24, 28, 28, ink);
  for (let i = 0; i < 7; i++) box(24, 84 + i * 34, 90 + ((seed * 31 + i * 47) % 60), 10, i === seed % 7 ? ink : soft);
  box(232, 32, 260, 18, dark ? [228, 228, 231] : [39, 39, 42]);
  box(820, 28, 108, 28, ink);
  for (let i = 0; i < 3; i++) {
    framed(232 + i * 236, 80, 220, 110);
    box(252 + i * 236, 102, 80, 8, soft);
    box(252 + i * 236, 126, 60 + ((seed * 53 + i * 71) % 100), 26, dark ? [228, 228, 231] : [39, 39, 42]);
  }
  framed(232, 214, 692, 354);
  for (let i = 0; i < 14; i++) {
    const h = 50 + ((seed * 97 + i * i * 37 + i * 61) % 230);
    box(260 + i * 47, 540 - h, 28, h, i % 5 === seed % 5 ? ink : soft);
  }
  const rows = Buffer.alloc(H * (W * 3 + 1));
  for (let y = 0; y < H; y++) px.copy(rows, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(W, 0);
  head.writeUInt32BE(H, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
