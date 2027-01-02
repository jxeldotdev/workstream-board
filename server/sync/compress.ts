// Makes the copy of a picture that goes to the bucket. It only gets bytes, so it cannot change the original.
import { imageSize, imageType, withoutMetadata, type Size } from "../image.ts";
import { optional } from "../messages/store.ts";

export const MOST = 5 * 1024 * 1024; // bytes of one picture in the bucket
const QUALITY = 80;
const MOST_PIXELS = 268_402_689; // more can fill the memory of the computer
const LARGEST = 40_000_000; // pixels of the copy
const LONGEST = 16_383; // pixels of one side of a WebP

export type Ready = Size & { bytes: Buffer; type: string };
// This picture does not go to the bucket, and the text says why. Another try gives the same.
export class Unfit extends Error {}

export type Compressor = { isOn: boolean; compress(bytes: Buffer): Promise<Ready> };

// Without the package, or where it has no program for this computer, pictures go as they are, without their metadata.
export async function openCompressor(): Promise<Compressor> {
  let sharp: any = null;
  try {
    sharp = (await optional("sharp")).default;
    sharp.concurrency(1);
    sharp.cache(false);
  } catch {
    sharp = null;
  }
  return { isOn: sharp !== null, compress: (bytes) => compress(bytes, sharp) };
}

async function compress(bytes: Buffer, sharp: any): Promise<Ready> {
  if (!imageType(bytes)) throw new Unfit("It is not a picture");
  const plain = withoutMetadata(bytes);
  const small = sharp && (await toWebp(bytes, sharp));
  if (!small && !plain) throw new Unfit("It is damaged");
  const best = small && (small.isChanged || !plain || small.bytes.length < plain.length) ? small.bytes : plain!;
  if (best.length > MOST) throw new Unfit(`It has more than ${MOST / 1024 / 1024} MB, also when compressed`);
  return { bytes: best, type: imageType(best)!, ...imageSize(best) };
}

// isChanged: it was turned or made smaller, so the original cannot take its place. Null for an animation that is too long.
async function toWebp(bytes: Buffer, sharp: any): Promise<{ bytes: Buffer; isChanged: boolean } | null> {
  try {
    const { width, height, pages = 1, orientation = 1 } = await sharp(bytes, { limitInputPixels: false }).metadata();
    const pixels = width * height * pages;
    if (pixels > MOST_PIXELS && pages > 1) return null;
    if (pixels > MOST_PIXELS) throw new Unfit(`It has ${Math.round(pixels / 1e6)} million pixels, which is too many`);
    const scale = pages > 1 ? 1 : Math.min(1, LONGEST / Math.max(width, height), Math.sqrt(LARGEST / pixels));
    let image = sharp(bytes, { animated: pages > 1, limitInputPixels: MOST_PIXELS, failOn: "error" });
    if (pages === 1) image = image.autoOrient();
    const isWide = width > height !== orientation > 4; // from 5 on, it lies on its side
    if (scale < 1) image = image.resize({ [isWide ? "width" : "height"]: Math.floor(Math.max(width, height) * scale) });
    // Without more words, sharp leaves out every metadata.
    return { bytes: await image.webp({ quality: QUALITY }).toBuffer(), isChanged: scale < 1 || orientation > 1 };
  } catch (error) {
    throw error instanceof Unfit ? error : new Unfit("It is damaged");
  }
}
