import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("../lib/auth", async (original) => ({
  ...(await original<typeof import("../lib/auth")>()),
  requireUser: vi.fn(),
}));
vi.mock("../lib/supabase/admin", () => ({ adminClient: vi.fn() }));
import { AppError, requireUser } from "../lib/auth";
import { adminClient } from "../lib/supabase/admin";
import { POST } from "../app/api/vivino-search/route";
import { hasFreeSearchCredit, searchVivino } from "../lib/tavily";
import { vivinoCandidates, vivinoProductUrl } from "../lib/vivino";
import { wineInput } from "../lib/domain";

const free = {
  account: {
    current_plan: "Researcher",
    plan_usage: 10,
    plan_limit: 1000,
    paygo_usage: 0,
    paygo_limit: null,
  },
};
const rate = vi.fn();
const fetcher = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TAVILY_API_KEY", "test-only-key");
  vi.stubEnv("TAVILY_SEARCH_ENABLED", "true");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  vi.stubGlobal("fetch", fetcher);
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
function req(
  q: unknown = "Russian Jack Sauvignon Blanc",
  origin = "http://localhost:3000",
) {
  return new Request("http://localhost:3000/api/vivino-search", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({ q }),
  });
}
it("keeps only safe product URLs and deduplicates languages without fabricating scores", () => {
  for (const url of [
    "https://vivino.com.evil.test/w/12",
    "http://www.vivino.com/w/12",
    "https://x@www.vivino.com/w/12",
    "https://www.vivino.com:8080/w/12",
    "https://www.vivino.com/toplists/foo",
    "https://www.vivino.com/w/12/redirect",
  ])
    expect(vivinoProductUrl(url)).toBeNull();
  const candidates = vivinoCandidates({
    results: [
      {
        title: "Russian Jack | Vivino Italiano",
        url: "https://www.vivino.com/it/russian-jack/w/1182890",
      },
      {
        title: "Russian Jack | Vivino English",
        url: "https://www.vivino.com/en/russian-jack/w/1182890?year=2025",
      },
      { title: "Rankings", url: "https://www.vivino.com/en/toplists/foo" },
      { title: "Different product", url: "https://www.vivino.com/w/13" },
    ],
  });
  expect(candidates).toEqual([
    { title: "Russian Jack", url: "https://www.vivino.com/w/1182890" },
    { title: "Different product", url: "https://www.vivino.com/w/13" },
  ]);
  expect(
    wineInput.shape.vivino_url.parse(
      "https://vivino.com/en/russian-jack/w/1182890?year=2025",
    ),
  ).toBe(candidates[0].url);
});
it("requires a free account with unused free allowance and no paid usage", () => {
  expect(hasFreeSearchCredit(free)).toBe(true);
  for (const patch of [
    { current_plan: "Developer" },
    { paygo_limit: 100 },
    { paygo_usage: 1 },
    { plan_usage: 990 },
    { plan_limit: 0 },
  ])
    expect(
      hasFreeSearchCredit({ account: { ...free.account, ...patch } }),
    ).toBe(false);
  expect(hasFreeSearchCredit({})).toBe(false);
});
it.each([401, 403])(
  "rejects unauthorized status %i before rate or provider calls",
  async (status) => {
    vi.mocked(requireUser).mockRejectedValue(new AppError(status, "denied"));
    expect((await POST(req())).status).toBe(status);
    expect(rate).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  },
);
it("denies foreign origins, extra private fields, large bodies and quota exhaustion before provider calls", async () => {
  expect((await POST(req("wine", "https://evil.test"))).status).toBe(403);
  expect((await POST(req("x"))).status).toBe(400);
  expect(
    (
      await POST(
        new Request(req().url, {
          method: "POST",
          headers: { origin: "http://localhost:3000" },
          body: JSON.stringify({ q: "wine", receipt: "private" }),
        }),
      )
    ).status,
  ).toBe(400);
  expect((await POST(req("x".repeat(3000)))).status).toBe(413);
  rate.mockResolvedValue({ data: false, error: null });
  expect((await POST(req())).status).toBe(429);
  expect(fetcher).not.toHaveBeenCalled();
});
it("makes one basic search only after free plan and shared quota checks", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(
      Response.json({
        results: [
          {
            title: "Russian Jack",
            url: "https://www.vivino.com/en/russian-jack/w/1182890",
          },
        ],
      }),
    );
  const response = await POST(req());
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual({
    candidates: [
      { title: "Russian Jack", url: "https://www.vivino.com/w/1182890" },
    ],
  });
  expect(rate.mock.calls[2][1]).toMatchObject({ max_hits: 900 });
  const body = JSON.parse(fetcher.mock.calls[1][1].body);
  expect(body).toEqual({
    query: "Russian Jack Sauvignon Blanc",
    search_depth: "basic",
    auto_parameters: false,
    include_domains: ["vivino.com"],
    max_results: 5,
    include_answer: false,
    include_raw_content: false,
    include_images: false,
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("stops on paid plans and provider errors without retry or leaking error details", async () => {
  fetcher.mockResolvedValueOnce(
    Response.json({ account: { ...free.account, current_plan: "Bootstrap" } }),
  );
  await expect(
    searchVivino("wine", new AbortController().signal),
  ).rejects.toMatchObject({ status: 429 });
  expect(fetcher).toHaveBeenCalledTimes(1);
  fetcher
    .mockReset()
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(
      Response.json({ error: "test-only-key upstream error" }, { status: 432 }),
    );
  const res = await POST(req());
  expect(res.status).toBe(429);
  expect(JSON.stringify(await res.json())).not.toContain("test-only-key");
  expect(fetcher).toHaveBeenCalledTimes(2);
});
