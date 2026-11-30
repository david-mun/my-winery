import { beforeAll, afterAll, beforeEach, afterEach, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { testDatabase } from "./support/database";
const a = "00000000-0000-4000-a000-000000000001",
  b = "00000000-0000-4000-a000-000000000002",
  inactive = "00000000-0000-4000-a000-000000000003";
const url = "https://www.vivino.com/w/1182890",
  other = "https://www.vivino.com/w/1655";
let db: PGlite;
const wine = () => ({
  name_ko: "선택 관측 와인",
  name_original: "Example Wine",
  producer: null,
  wine_type: "white",
  grape: null,
  country: null,
  region: null,
  description: "내 설명",
  vivino_url: url,
  vivino_observation: { source_url: url, score: 4.1, checked_on: "2026-11-29" },
});
const receipt = (bottle: unknown) => ({
  purchased_on: "2026-10-10",
  paid_amount: 39900,
  discount_amount: 0,
  lines: [
    {
      line_kind: "bundle",
      raw_label: "세트",
      line_amount: 39900,
      wines: [bottle, { wine_name: "다른 와인", bottle_quantity: 1 }],
    },
  ],
});
async function as(id: string | null, role = "authenticated") {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
    id ?? "",
  ]);
  await db.exec(`set role ${role}`);
}
async function one(sql: string, args: unknown[] = []) {
  return (await db.query<Record<string, unknown>>(sql, args)).rows[0];
}
async function denied(sql: string, args: unknown[] = []) {
  await db.exec("savepoint denied");
  await expect(db.query(sql, args)).rejects.toBeDefined();
  await db.exec("rollback to savepoint denied");
}
async function save(payload = wine(), target: string | null = null) {
  return (await one("select save_wine_with_observation($1,$2) r", [
    payload,
    target,
  ]))!.r as { id: string };
}
beforeAll(async () => {
  db = await testDatabase();
  for (const id of [a, b, inactive]) {
    await db.query("insert into auth.users(id) values($1)", [id]);
    await db.query("insert into profiles(id,status) values($1,$2)", [
      id,
      id === inactive ? "disabled" : "active",
    ]);
    await db.query(
      "insert into app_user_roles(user_id,role) values($1,'member')",
      [id],
    );
  }
}, 30000);
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec("begin");
  await as(a);
});
afterEach(async () => {
  await db.exec("rollback;reset role");
});

it("atomically creates and updates one selected observation for new and existing wine forms, preserves history and supports clear", async () => {
  const { id } = await save();
  await denied("select private.sync_selected_vivino($1,$2,$3)", [
    id,
    url,
    wine().vivino_observation,
  ]);
  const current = await one(
    "select id,score,source_url,checked_on,rating_scope,vintage_label from external_ratings where is_selected_reference",
  );
  expect(current).toMatchObject({
    score: "4.1",
    source_url: url,
    rating_scope: "UNKNOWN",
    vintage_label: "UNKNOWN",
  });
  await db.query(
    "insert into external_ratings(owner_id,wine_id,source,score,rating_scope,vintage_label,source_url,notes) values($1,$2,'vivino',3.8,'ALL_VINTAGES','UNKNOWN',$3,'과거 수동 기록')",
    [a, id, url],
  );
  const updated = {
    ...wine(),
    vivino_url: other,
    vivino_observation: {
      source_url: other,
      score: 3.9,
      checked_on: "2026-11-29",
    },
  };
  await save(updated, id);
  await save(updated, id);
  expect(
    await one(
      "select id,score,source_url from external_ratings where is_selected_reference",
    ),
  ).toMatchObject({ id: current!.id, score: "3.9", source_url: other });
  expect((await one("select count(*)::int n from external_ratings"))!.n).toBe(
    2,
  );
  await db.query("select save_wine_with_observation($1,$2)", [
    { ...wine(), vivino_url: null, vivino_observation: undefined },
    id,
  ]);
  expect(
    (await one(
      "select count(*)::int n from external_ratings where is_selected_reference",
    ))!.n,
  ).toBe(0);
  expect((await one("select notes from external_ratings"))!.notes).toBe(
    "과거 수동 기록",
  );
});
it("creates/refreshes the selected observation through purchase add, owner reuse and purchase editing without splitting a bundle", async () => {
  const input = {
    wine_name: wine().name_ko,
    bottle_quantity: 1,
    vivino_url: url,
    vivino_observation: wine().vivino_observation,
  };
  const saved = (await one("select save_receipt_targets($1) r", [
    receipt(input),
  ]))!.r as { id: string; targets: string[][] };
  const id = saved.targets[0][0];
  expect(
    await one(
      "select score,source_url from external_ratings where is_selected_reference",
    ),
  ).toMatchObject({ score: "4.1", source_url: url });
  const next = {
    ...input,
    wine_id: id,
    vivino_url: other,
    vivino_observation: {
      source_url: other,
      score: 3.9,
      checked_on: "2026-11-29",
    },
  };
  await db.query("select save_receipt_targets($1)", [receipt(next)]);
  await db.query("select save_receipt_targets($1)", [
    {
      ...receipt({
        ...next,
        vivino_observation: {
          source_url: other,
          score: 4,
          checked_on: "2026-11-29",
        },
      }),
      id: saved.id,
      version: 1,
    },
  ]);
  expect(
    await one(
      "select score,source_url from external_ratings where is_selected_reference",
    ),
  ).toMatchObject({ score: "4.0", source_url: other });
  expect((await one("select count(*)::int n from external_ratings"))!.n).toBe(
    1,
  );
  expect((await one("select count(*)::int n from wines"))!.n).toBe(2);
  expect(
    (await one(
      "select bool_and(allocated_amount is null) ok from receipt_line_wines",
    ))!.ok,
  ).toBe(true);
});
it("keeps a previous score for unchanged legacy edits, but never transfers it to a different URL or invents a failed observation date", async () => {
  const { id } = await save();
  await db.query("select save_wine_with_observation($1,$2)", [
    { description: "수정한 설명", vivino_url: url },
    id,
  ]);
  expect((await one("select score from external_ratings"))!.score).toBe("4.1");
  await db.query("select save_wine_with_observation($1,$2)", [
    { vivino_url: other },
    id,
  ]);
  expect(
    await one("select score,checked_on,source_url from external_ratings"),
  ).toMatchObject({ score: null, checked_on: null, source_url: other });
});
it("rolls back bad observations and blocks cross-owner, inactive, anon and forged-owner writes through every RPC", async () => {
  const { id } = await save();
  for (const patch of [
    { source_url: other },
    { score: 6 },
    { score: 4.15 },
    { checked_on: "2999-01-01" },
    { checked_on: null },
  ]) {
    const invalid = {
      ...wine(),
      vivino_observation: { ...wine().vivino_observation, ...patch },
    };
    await denied("select save_wine_with_observation($1,$2)", [invalid, id]);
    await denied("select save_receipt_targets($1)", [
      receipt({
        wine_id: id,
        bottle_quantity: 1,
        vivino_url: url,
        vivino_observation: invalid.vivino_observation,
      }),
    ]);
  }
  await denied("select save_wine_with_observation($1,null)", [
    { ...wine(), name_ko: "타인 소유", owner_id: b },
  ]);
  await denied("select save_receipt_targets($1)", [
    {
      ...receipt({
        wine_id: id,
        bottle_quantity: 1,
        vivino_url: other,
        vivino_observation: {
          source_url: other,
          score: 4,
          checked_on: "2026-11-29",
        },
      }),
      paid_amount: 123,
    },
  ]);
  expect((await one("select count(*)::int n from purchase_receipts"))!.n).toBe(
    0,
  );
  for (const [owner, role] of [
    [b, "authenticated"],
    [inactive, "authenticated"],
    [null, "anon"],
  ] as const) {
    await as(owner, role);
    await denied("select save_wine_with_observation($1,$2)", [wine(), id]);
    await denied("select save_receipt_targets($1)", [
      receipt({
        wine_id: id,
        bottle_quantity: 1,
        vivino_url: url,
        vivino_observation: wine().vivino_observation,
      }),
    ]);
    if (role === "anon") await denied("select * from external_ratings");
    else
      expect(
        (await db.query("select * from external_ratings")).rows,
      ).toHaveLength(0);
  }
});
