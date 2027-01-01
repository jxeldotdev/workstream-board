export type Size = { width: number | null; height: number | null };
const UNKNOWN: Size = { width: null, height: null };

export const MAX_IMAGES = 60; // that the board shows of one plan
// A picture in the folder of a plan. The id changes when the file does. nn: the task that it belongs to.
export type PlanImage = Size & { id: string; path: string; name: string; nn: string | null; at: string };

export const HEADER_BYTES = 128 * 1024;

// The bytes decide the type, so a file that only has an image name is refused.
export function imageType(b: Buffer): string | null {
  if (b.subarray(0, 8).toString("latin1") === "\x89PNG\r\n\x1a\n") return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (/^GIF8[79]a/.test(b.subarray(0, 6).toString("latin1"))) return "image/gif";
  return /^RIFF[\s\S]{4}WEBP/.test(b.subarray(0, 12).toString("latin1")) ? "image/webp" : null;
}

// Reads width and height from the first bytes of an image.
export function imageSize(b: Buffer): Size {
  const type = imageType(b);
  let size: Size = UNKNOWN;
  try {
    if (type === "image/png" && b.toString("latin1", 12, 16) === "IHDR") size = { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    else if (type === "image/gif") size = { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    else if (type === "image/jpeg") size = jpeg(b);
    else if (type === "image/webp") size = webp(b);
  } catch {}
  return size.width && size.height ? size : UNKNOWN;
}

function jpeg(b: Buffer): Size {
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return UNKNOWN;
    const marker = b.readUInt8(i + 1);
    if (marker === 0xff) i++;
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    } else i += 2 + b.readUInt16BE(i + 2);
  }
  return UNKNOWN;
}

function webp(b: Buffer): Size {
  const kind = b.toString("latin1", 12, 16);
  if (kind === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  if (kind === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (kind !== "VP8L") return UNKNOWN;
  const bits = b.readUInt32LE(21);
  return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
}

// The picture without what else its file can hold, such as the place, the camera, comments or an older thumbnail. Nothing is encoded again.
// Null when the file ends too early or is damaged. A JPEG also loses the note that it must be turned.
export function withoutMetadata(b: Buffer): Buffer | null {
  const cut = CUTS[imageType(b) ?? ""];
  try {
    const parts = cut?.(b);
    return parts ? Buffer.concat(parts) : null;
  } catch {
    return null;
  }
}

const CUTS: Record<string, (b: Buffer) => Buffer[] | null> = { "image/png": cutPng, "image/jpeg": cutJpeg, "image/gif": cutGif, "image/webp": cutWebp };
const PNG_PARTS = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "bKGD", "pHYs", "sBIT", "acTL", "fcTL", "fdAT"]);
const WEBP_PARTS = new Set(["VP8X", "VP8 ", "VP8L", "ALPH", "ANIM", "ANMF", "ICCP"]);

// Gives a part of the file, and fails when the file ends before it.
function part(b: Buffer, from: number, to: number): Buffer {
  if (to > b.length) throw new RangeError("the file ends too early");
  return b.subarray(from, to);
}

function cutPng(b: Buffer): Buffer[] | null {
  const out = [b.subarray(0, 8)];
  for (let i = 8, end; ; i = end) {
    const name = b.toString("latin1", i + 4, i + 8);
    const whole = part(b, i, (end = i + 12 + b.readUInt32BE(i)));
    if (PNG_PARTS.has(name)) out.push(whole);
    if (name === "IEND") return out;
  }
}

function cutJpeg(b: Buffer): Buffer[] | null {
  const out = [b.subarray(0, 2)];
  for (let i = 2; ; ) {
    if (b[i] !== 0xff) return null;
    const marker = b.readUInt8(i + 1);
    if (marker === 0xff) i++;
    else if (marker === 0xd9) return [...out, b.subarray(i, i + 2)];
    else {
      let end = i + 2 + b.readUInt16BE(i + 2);
      const says = (word: string) => b.toString("latin1", i + 4, i + 4 + word.length) === word;
      const isApp = marker >= 0xe0 && marker <= 0xef;
      const isKept = isApp ? (marker === 0xe0 && says("JFIF")) || (marker === 0xe2 && says("ICC_PROFILE")) || (marker === 0xee && says("Adobe")) : marker !== 0xfe;
      // After the start of a scan come its pixels, until the next marker that is no part of them.
      if (marker === 0xda) while (b[end] !== 0xff || b[end + 1] === 0 || (b[end + 1]! >= 0xd0 && b[end + 1]! <= 0xd7)) if (++end >= b.length) return null;
      const whole = part(b, i, end);
      if (isKept) out.push(whole);
      i = end;
    }
  }
}

function cutGif(b: Buffer): Buffer[] | null {
  const colours = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const afterBlocks = (i: number) => {
    while (b.readUInt8(i)) i += 1 + b.readUInt8(i);
    return i + 1;
  };
  let i = 13 + colours(b.readUInt8(10));
  const out = [part(b, 0, i)];
  for (let end; ; i = end) {
    const kind = b.readUInt8(i);
    if (kind === 0x3b) return [...out, b.subarray(i, i + 1)];
    if (kind !== 0x21 && kind !== 0x2c) return null;
    end = kind === 0x21 ? afterBlocks(i + 2) : afterBlocks(i + 11 + colours(b.readUInt8(i + 9)));
    const label = b.readUInt8(i + 1);
    // Of the blocks of other programs, only the one that says how often it plays.
    const isKept = kind === 0x2c || label === 0xf9 || label === 0x01 || (label === 0xff && /^(?:NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(b.toString("latin1", i + 3, i + 14)));
    const whole = part(b, i, end);
    if (isKept) out.push(whole);
  }
}

function cutWebp(b: Buffer): Buffer[] | null {
  const last = 8 + b.readUInt32LE(4), out: Buffer[] = [];
  part(b, 0, last);
  for (let i = 12, end; i < last; i = end) {
    const name = b.toString("latin1", i, i + 4), size = b.readUInt32LE(i + 4);
    const whole = Buffer.from(part(b, i, (end = i + 8 + size + (size % 2))));
    if (name === "VP8X") whole[8]! &= ~0x0c; // it says that there is Exif and XMP
    if (WEBP_PARTS.has(name)) out.push(whole);
  }
  const head = Buffer.from(b.subarray(0, 12));
  head.writeUInt32LE(4 + out.reduce((n, p) => n + p.length, 0), 4);
  return out.length ? [head, ...out] : null;
}
