export type Size = { width: number | null; height: number | null };
const UNKNOWN: Size = { width: null, height: null };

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
    const marker = b[i + 1];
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
