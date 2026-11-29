import { z } from "zod";

// Only product references; discard rankings, homepages, tracking and vintage queries.
export function vivinoProductUrl(value: string): string | null {
  try {
    const u = new URL(value);
    if (
      u.protocol !== "https:" ||
      !["vivino.com", "www.vivino.com"].includes(u.hostname) ||
      u.username ||
      u.password ||
      u.port
    )
      return null;
    const id = u.pathname.match(/\/w\/([1-9]\d{0,14})\/?$/)?.[1];
    return id ? `https://www.vivino.com/w/${id}` : null;
  } catch {
    return null;
  }
}
export const vivinoReference = z
  .string()
  .max(1000)
  .transform((v, ctx) => {
    const url = vivinoProductUrl(v);
    if (!url) {
      ctx.addIssue({
        code: "custom",
        message: "Vivino 상품 페이지 주소를 선택해 주세요.",
      });
      return z.NEVER;
    }
    return url;
  })
  .nullable()
  .optional();
export type VivinoCandidate = { title: string; url: string };
export function vivinoCandidates(value: unknown): VivinoCandidate[] {
  const parsed = z
    .object({
      results: z.array(
        z.object({
          title: z.string().min(1).max(500),
          url: z.string().max(2000),
        }),
      ),
    })
    .parse(value);
  const unique = new Map<string, VivinoCandidate>();
  for (const row of parsed.results) {
    const url = vivinoProductUrl(row.url);
    if (url && !unique.has(url))
      unique.set(url, {
        title: row.title.replace(/\s*\|\s*Vivino.*$/i, "").trim(),
        url,
      });
  }
  return [...unique.values()].slice(0, 5);
}
