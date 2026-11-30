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
export const vivinoObservation = z
  .object({
    source_url: vivinoReference.unwrap().unwrap(),
    score: z.number().min(0).max(5).multipleOf(0.1).nullable(),
    checked_on: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine(
        (v) =>
          !isNaN(Date.parse(v)) &&
          new Date(v).toISOString().slice(0, 10) === v &&
          v <=
            new Intl.DateTimeFormat("en-CA", {
              timeZone: "Asia/Seoul",
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
            }).format(new Date()),
      )
      .nullable(),
  })
  .strict()
  .refine(
    (v) => (v.score === null) === (v.checked_on === null),
    "평점과 확인일을 함께 확인해 주세요.",
  );
export type VivinoObservation = z.infer<typeof vivinoObservation>;

// Read only an explicit AggregateRating on the selected Product's public JSON-LD.
// Never infer a score from review text, recommended products, or a model's memory.
export function publicVivinoRating(html: string, selectedUrl: string) {
  const canonical = vivinoProductUrl(selectedUrl);
  if (!canonical) return null;
  const matches: { score: number; title: string }[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    if (row["@graph"]) visit(row["@graph"]);
    const type = row["@type"];
    if (!(Array.isArray(type) ? type.includes("Product") : type === "Product"))
      return;
    if (
      typeof row.url !== "string" ||
      /[?&](year|vintage)=/i.test(row.url) ||
      vivinoProductUrl(row.url) !== canonical
    )
      return;
    const rating = row.aggregateRating as Record<string, unknown> | undefined;
    if (
      !rating ||
      rating["@type"] !== "AggregateRating" ||
      Number(rating.bestRating) !== 5 ||
      !(Number(rating.ratingCount) > 0)
    )
      return;
    if (
      !["number", "string"].includes(typeof rating.ratingValue) ||
      String(rating.ratingValue).trim() === ""
    )
      return;
    const score = Number(rating.ratingValue);
    if (
      !Number.isFinite(score) ||
      score < 0 ||
      score > 5 ||
      Math.abs(score * 10 - Math.round(score * 10)) > 1e-8
    )
      return;
    if (typeof row.name === "string" && row.name.trim())
      matches.push({ score, title: row.name.slice(0, 200).trim() });
  };
  for (const script of html.matchAll(
    /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi,
  )) {
    try {
      visit(JSON.parse(script[1]));
    } catch {
      /* Invalid structured data is not evidence. */
    }
  }
  return matches.length && new Set(matches.map((m) => m.score)).size === 1
    ? matches[0]
    : null;
}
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
