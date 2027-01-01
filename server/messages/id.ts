// Ids for events. The server, the command and the browser use this file.
let last = 0n;

// A ULID: 48 bits of time and 80 random bits. Ids from one process always go up, also within a millisecond.
export function ulid(now: number): string {
  const random = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const next = (BigInt(now) << 80n) | BigInt(`0x${random}`);
  last = next > last ? next : last + 1n;
  return last.toString(32).padStart(26, "0").replace(/[a-v]/g, (c) => "ABCDEFGHJKMNPQRSTVWXYZ"[parseInt(c, 32) - 10]!);
}
