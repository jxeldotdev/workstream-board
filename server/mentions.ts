import { TICKET_ID } from "./state.ts";

// Finds plan folders and ticket files named in free text.
export type Mention = { slug: string | null; nn: string | null; file: string | null };

const TICKET = new RegExp(`tickets/(?:(\\*)|(${TICKET_ID})(?![0-9A-Za-z])(-[\\w-]+)?)`, "g");

export function mentions(text: string, plansName: string): Mention[] {
  const name = plansName.replace(/[^\w-]/g, "\\$&");
  const slugs = [...text.matchAll(new RegExp(`(?:^|[/\\s"'\`(=])${name}/([\\w@~+-][\\w.@~+-]*)`, "g"))].map((m) => ({
    slug: m[1]!.replace(/\.+$/, ""),
    end: m.index + m[0].length,
  }));
  const only = new Set(slugs.map((s) => s.slug)).size === 1 ? slugs[0]!.slug : null;
  const out: Mention[] = [];
  const used = new Set<number>();
  for (const m of text.matchAll(TICKET)) {
    const owner = slugs.find((s) => s.end + 1 === m.index);
    if (owner) used.add(owner.end);
    out.push({ slug: owner?.slug ?? only, nn: m[1] ?? m[2]!, file: m[2] && m[3] ? m[2] + m[3] : null });
  }
  for (const s of slugs) if (!used.has(s.end)) out.push({ slug: s.slug, nn: null, file: null });
  return out;
}

// The longest ticket file name, without .md, that the text holds as words of its own. With `last`, the text must end with it.
export function stemIn(text: string, stems: Iterable<string>, last = false): string | undefined {
  const holds = (stem: string) => {
    for (let i = text.indexOf(stem); i !== -1; i = text.indexOf(stem, i + 1)) {
      const after = text[i + stem.length] ?? "";
      if (!/[A-Za-z0-9]/.test(text[i - 1] ?? "") && (last ? !after : !/[A-Za-z0-9]/.test(after))) return true;
    }
    return false;
  };
  return [...stems].filter(holds).sort((a, b) => b.length - a.length)[0];
}
