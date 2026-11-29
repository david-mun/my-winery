import "server-only";
import type { pageUser } from "./auth";
import type { Collection } from "./domain";

const tables = {
  wines: "wines",
  notes: "tasting_notes",
  ratings: "external_ratings",
  receipts: "purchase_receipts",
  lines: "receipt_lines",
  links: "receipt_line_wines",
  merchants: "merchants",
  assets: "media_assets",
} satisfies Record<keyof Collection, string>;

type Selection<Part extends keyof Collection> = {
  [Key in Part]:
    | true
    | { column: keyof Collection[Key][number] & string; value: string };
};

export async function collection<Part extends keyof Collection>(
  { db, user }: Pick<Awaited<ReturnType<typeof pageUser>>, "db" | "user">,
  selection: Selection<Part>,
): Promise<Pick<Collection, Part>> {
  const parts = Object.keys(selection) as Part[];
  const results = await Promise.all(
    parts.map(async (part) => {
      const filter = selection[part];
      let query = db
        .from(tables[part])
        .select("*")
        .eq("owner_id", user.id)
        .limit(10000);
      if (filter !== true) {
        const column: string = filter.column;
        query = query.eq(column, filter.value);
      }
      if (part === "assets")
        query = query.order("created_at", { ascending: false });

      const { data, error } = await query;
      if (error)
        throw new Error(
          "자료를 불러오지 못했습니다. DB 마이그레이션과 연결을 확인해 주세요.",
        );
      return [part, (data ?? []).map(normalizeRow)] as const;
    }),
  );
  return Object.fromEntries(results) as Pick<Collection, Part>;
}

function normalizeRow(row: Record<string, unknown>) {
  const copy = { ...row };
  for (const key of [
    "my_rating",
    "score",
    "paid_amount",
    "discount_amount",
    "gross_items_amount",
    "bundle_amount",
    "line_amount",
    "allocated_amount",
    "bottle_quantity",
    "version",
    "source_row",
    "line_no",
  ]) {
    if (copy[key] != null) {
      const value = Number(copy[key]);
      if (!Number.isFinite(value)) throw new Error("유효하지 않은 숫자 응답");
      copy[key] = value;
    }
  }
  for (const key of ["purchased_on", "tasted_on", "checked_on"])
    if (typeof copy[key] === "string") copy[key] = copy[key].slice(0, 10);
  return copy;
}
