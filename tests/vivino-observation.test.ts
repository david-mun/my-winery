import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("../lib/auth", async (original) => ({
  ...(await original<typeof import("../lib/auth")>()),
  requireUser: vi.fn(),
}));
vi.mock("../lib/supabase/admin", () => ({ adminClient: vi.fn() }));
import { publicVivinoRating, vivinoObservation } from "../lib/vivino";
import { observeVivino } from "../lib/vivino-observation";
import { POST } from "../app/api/vivino-observation/route";
import { AppError, requireUser } from "../lib/auth";
import { adminClient } from "../lib/supabase/admin";
import { today, wineInput, wineSummary, emptyCollection } from "../lib/domain";
const url = "https://www.vivino.com/w/1182890";
it("shows the latest confirmed observation and lets a new manual entry replace a legacy selected reference", () => {
  const wine = {
    id: "wine",
    name_ko: "Test",
    name_original: null,
    producer: null,
    wine_type: "white" as const,
    country: null,
    region: null,
    grape: null,
    description: null,
    vivino_url: url,
  };
  const data = emptyCollection();
  const base = {
    wine_id: wine.id,
    source: "vivino" as const,
    rating_scope: "UNKNOWN" as const,
    vintage_label: "UNKNOWN",
    verification_status: "unverified" as const,
    notes: null,
    created_at: "2026-11-29",
  };
  data.ratings = [
    {
      ...base,
      id: "old",
      source_url: "https://www.vivino.com/w/1655",
      score: 4.8,
      checked_on: "2026-11-29",
    },
    {
      ...base,
      id: "current",
      source_url: url,
      score: null,
      checked_on: null,
      is_selected_reference: true,
    },
  ];
  expect(wineSummary(wine, data).rating?.id).toBe("old");
  data.ratings[1].score = 4.1;
  data.ratings[1].checked_on = "2026-11-30";
  data.ratings[1].created_at = "2026-11-30T01:00:00Z";
  data.ratings.push({
    ...base,
    id: "manual",
    source_url: "https://www.vivino.com/w/1655",
    score: 4.3,
    checked_on: "2026-11-30",
    created_at: "2026-11-30T02:00:00Z",
  });
  expect(wineSummary(wine, data).rating?.id).toBe("manual");
  expect(wineSummary(wine, data).rating?.score).toBe(4.3);
  data.ratings[2].checked_on = "2026-11-28";
  expect(wineSummary(wine, data).rating?.id).toBe("current");
});
const row = {
  "@type": "Product",
  name: "Russian Jack Sauvignon Blanc",
  url,
  aggregateRating: {
    "@type": "AggregateRating",
    ratingValue: "4.1",
    bestRating: "5",
    ratingCount: "15949",
  },
};
const html = (value: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
const fetcher = vi.fn(),
  rate = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetcher);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  vi.mocked(requireUser).mockResolvedValue({
    user: { id: "owner-a" },
  } as Awaited<ReturnType<typeof requireUser>>);
  vi.mocked(adminClient).mockReturnValue({ rpc: rate } as unknown as ReturnType<
    typeof adminClient
  >);
  rate.mockResolvedValue({ data: true, error: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("reads only the selected product aggregate on a five-point scale, never review text or another wine", () => {
  expect(publicVivinoRating(html({ "@graph": [row] }), url)).toEqual({
    score: 4.1,
    title: row.name,
  });
  expect(publicVivinoRating("Review 4.8; similar wine 4.5", url)).toBeNull();
  for (const patch of [
    { url: "https://www.vivino.com/w/1655" },
    { url: url + "?year=2024" },
    { "@type": "Review" },
  ])
    expect(publicVivinoRating(html({ ...row, ...patch }), url)).toBeNull();
  for (const patch of [
    { bestRating: 100 },
    { ratingValue: "4.13" },
    { ratingValue: 6 },
    { ratingValue: "" },
    { ratingCount: 0 },
  ])
    expect(
      publicVivinoRating(
        html({ ...row, aggregateRating: { ...row.aggregateRating, ...patch } }),
        url,
      ),
    ).toBeNull();
  expect(
    publicVivinoRating(
      html([
        row,
        {
          ...row,
          aggregateRating: { ...row.aggregateRating, ratingValue: 3.9 },
        },
      ]),
      url,
    ),
  ).toBeNull();
});
it("fetches public metadata without an API key and validates the product ID through each redirect", async () => {
  fetcher
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "/en/russian-jack/w/1182890" },
      }),
    )
    .mockResolvedValueOnce(
      new Response(html(row), { headers: { "Content-Type": "text/html" } }),
    );
  expect(await observeVivino(url, new AbortController().signal)).toEqual({
    observation: { source_url: url, score: 4.1, checked_on: today() },
    title: row.name,
  });
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    redirect: "manual",
    cache: "no-store",
    headers: { Accept: "text/html" },
  });
  expect(fetcher.mock.calls[0][1].headers.Authorization).toBeUndefined();
});
it.each([
  "https://evil.test/w/1182890",
  "https://www.vivino.com/w/1655",
  url + "?year=2025",
])(
  "does not follow an untrusted/different/vintage redirect: %s",
  async (target) => {
    fetcher.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: target } }),
    );
    expect(
      (await observeVivino(url, new AbortController().signal)).observation
        .score,
    ).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);
it("leaves blocked, oversized, missing and malformed pages unknown without retries or an invented check date", async () => {
  for (const response of [
    new Response("blocked", { status: 403 }),
    new Response("{}", { headers: { "Content-Type": "application/json" } }),
    new Response("bad", {
      headers: { "Content-Type": "text/html", "Content-Length": "5000000" },
    }),
    new Response("no aggregate", { headers: { "Content-Type": "text/html" } }),
  ]) {
    fetcher.mockReset().mockResolvedValueOnce(response);
    expect(
      (await observeVivino(url, new AbortController().signal)).observation,
    ).toEqual({ source_url: url, score: null, checked_on: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
});
it("validates observed dates, score precision and a matching selected URL", () => {
  expect(
    vivinoObservation.parse({
      source_url: url,
      score: 4.1,
      checked_on: today(),
    }).score,
  ).toBe(4.1);
  for (const patch of [
    { score: 4.15 },
    { score: 4.1, checked_on: null },
    { checked_on: "2026-02-30" },
    { checked_on: "2999-01-01" },
  ])
    expect(
      vivinoObservation.safeParse({
        source_url: url,
        score: null,
        checked_on: null,
        ...patch,
      }).success,
    ).toBe(false);
  expect(
    wineInput.safeParse({
      name_ko: "Wine",
      name_original: null,
      producer: null,
      wine_type: "white",
      grape: null,
      country: null,
      region: null,
      description: null,
      vivino_url: url,
      vivino_observation: {
        source_url: "https://www.vivino.com/w/1655",
        score: null,
        checked_on: null,
      },
    }).success,
  ).toBe(false);
});
const req = (body: unknown, origin = "http://localhost:3000") =>
  new Request("http://localhost:3000/api/vivino-observation", {
    method: "POST",
    headers: { origin },
    body: JSON.stringify(body),
  });
it("requires active-member authentication, same origin, safe URLs and rate allowance before a public fetch", async () => {
  expect((await POST(req({ url }, "https://evil.test"))).status).toBe(403);
  vi.mocked(requireUser).mockRejectedValueOnce(new AppError(401, "denied"));
  expect((await POST(req({ url }))).status).toBe(401);
  vi.mocked(requireUser).mockRejectedValueOnce(new AppError(403, "inactive"));
  expect((await POST(req({ url }))).status).toBe(403);
  expect((await POST(req({ url: "https://localhost/w/1182890" }))).status).toBe(
    400,
  );
  expect((await POST(req({ url, owner_id: "other" }))).status).toBe(400);
  rate.mockResolvedValueOnce({ data: false, error: null });
  expect((await POST(req({ url }))).status).toBe(429);
  expect(fetcher).not.toHaveBeenCalled();
});
it("returns a bounded observation preview and no private/public response cache", async () => {
  fetcher.mockResolvedValueOnce(
    new Response(html(row), { headers: { "Content-Type": "text/html" } }),
  );
  const res = await POST(req({ url }));
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  expect((await res.json()).observation.score).toBe(4.1);
});
