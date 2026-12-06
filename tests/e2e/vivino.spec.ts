import { test, expect, type Page } from "@playwright/test";
import { today } from "../../lib/domain";

const firstUrl = "https://www.vivino.com/w/1655";
const secondUrl = "https://www.vivino.com/w/1182890";
async function createWine(page: Page, name: string, legacy = false) {
  const res = await page.request.post("/api/wines", {
    headers: { Origin: "http://127.0.0.1:3100" },
    data: {
      name_ko: name,
      name_original: "Cabernet Sauvignon",
      producer: null,
      wine_type: "red",
      country: null,
      region: null,
      grape: "Cabernet Sauvignon",
      description: null,
      ...(legacy
        ? {
            vivino_url: firstUrl,
            vivino_observation: {
              source_url: firstUrl,
              score: 4.8,
              checked_on: today(),
            },
          }
        : {}),
    },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()).id as string;
}
async function openObservation(page: Page) {
  await page.getByText("외부 평점 관측 추가", { exact: true }).click();
  return page.locator("form").filter({
    has: page.getByRole("button", { name: "관측 추가", exact: true }),
  });
}
test.beforeEach(async ({ page }, info) => {
  await page.goto("/login");
  await page
    .getByLabel("이메일", { exact: true })
    .fill(`vivino-${info.project.name}@example.test`);
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill("LocalTestPassword123!");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page).toHaveURL(/\/wines$/);
});

test("owner edits an existing observation without duplicates and matching controls, while another owner cannot patch it", async ({
  page,
  browser,
}, info) => {
  const id = await createWine(page, `Editable ${info.project.name}`, true);
  await page.goto(`/wines/${id}`);
  const row = page.locator(".record-row").filter({ hasText: "★ 4.8" });
  await row.getByText("외부 평점 수정", { exact: true }).click();
  await expect(row.getByLabel("Vivino URL", { exact: true })).toHaveValue(
    firstUrl,
  );
  await expect(row.getByLabel("Vivino 점수", { exact: true })).toHaveValue(
    "4.8",
  );
  await expect(page.getByLabel("상품 매칭 상태")).toHaveCount(0);
  await expect(
    page.getByText(/매칭 미검증|매칭 확인됨|매칭 확인 필요/),
  ).toHaveCount(0);
  await row.getByLabel("Vivino URL", { exact: true }).fill(secondUrl);
  await expect(row.getByLabel("Vivino 점수", { exact: true })).toBeEmpty();
  await row.getByLabel("Vivino 점수", { exact: true }).fill("4.6");
  await row.getByLabel("메모", { exact: true }).fill("직접 확인 후 수정");
  const saved = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname.startsWith("/api/ratings/") &&
      req.method() === "PATCH",
  );
  await row
    .getByRole("button", { name: "관측 수정 저장", exact: true })
    .click();
  const req = await saved;
  const ratingId = new URL(req.url()).pathname.split("/").pop();
  await expect(page.getByText("외부 평점 기록을 수정했습니다.")).toBeVisible();
  await page.reload();
  const records = page.locator("section").filter({
    has: page.getByRole("heading", { name: "외부 평점 기록", exact: true }),
  });
  await expect(records.locator(".record-row")).toHaveCount(1);
  await expect(records.getByText("★ 4.6", { exact: true })).toBeVisible();
  await expect(
    records.getByRole("link", { name: "Vivino에서 보기 ↗" }),
  ).toHaveAttribute("href", secondUrl);
  await expect(
    records.locator("p.review-text").filter({ hasText: "직접 확인 후 수정" }),
  ).toBeVisible();
  const other = await browser.newContext({ baseURL: "http://127.0.0.1:3100" });
  const login = await other.request.post("/api/auth/login", {
    headers: { Origin: "http://127.0.0.1:3100" },
    data: {
      email: `rating-other-${info.project.name}@example.test`,
      password: "LocalTestPassword123!",
    },
  });
  expect(login.ok()).toBe(true);
  const denied = await other.request.patch(`/api/ratings/${ratingId}`, {
    headers: { Origin: "http://127.0.0.1:3100" },
    data: { ...req.postDataJSON(), score: 1 },
  });
  // PostgREST single-row updates can report an RLS-hidden row as 400 or 404.
  expect([400, 404]).toContain(denied.status());
  await other.close();
  await page.goto("/wines");
  await expect(
    page
      .locator(".wine-card")
      .filter({ hasText: `Editable ${info.project.name}` }),
  ).toContainText("4.6");
});

test("existing wine searches and saves a manual observation ahead of its legacy reference, without editing that reference", async ({
  page,
}, info) => {
  const name = `Cabernet ${info.project.name}`;
  const id = await createWine(page, name, true);
  let searches = 0;
  let lookups = 0;
  await page.route("**/api/vivino-observation", (route) => {
    lookups++;
    return route.abort();
  });
  await page.route("**/api/vivino-search", (route) => {
    searches++;
    expect(route.request().postDataJSON()).toEqual({ q: "Cabernet Sauvignon" });
    return route.fulfill({
      json: {
        candidates: [
          { title: "Cabernet Sauvignon A", url: firstUrl },
          { title: "Cabernet Sauvignon B", url: secondUrl },
        ],
      },
    });
  });
  await page.goto(`/wines/${id}`);
  await expect(page.getByText("★ 4.8", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Vivino 상품 보기 ↗", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Vivino 참고 링크", { exact: true })).toHaveCount(
    0,
  );
  const form = await openObservation(page);
  await expect(form.getByLabel("Vivino 검색어", { exact: true })).toHaveValue(
    "Cabernet Sauvignon",
  );
  expect(searches).toBe(0);
  await form.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await expect(form.getByRole("button", { name: "선택됨" })).toHaveCount(0);
  await form.getByRole("button", { name: "이 상품 선택" }).nth(1).click();
  await expect(form.getByLabel("Vivino URL", { exact: true })).toHaveValue(
    secondUrl,
  );
  await expect(form.getByLabel("Vivino 점수", { exact: true })).toBeEmpty();
  await expect(
    form.getByRole("link", { name: "Vivino 상품 확인 ↗" }),
  ).toHaveAttribute("href", secondUrl);
  await form.getByLabel("Vivino 점수", { exact: true }).fill("4.2");
  await form.screenshot({
    path: `test-results/vivino-observation-${info.project.name}.png`,
  });
  const saved = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/ratings" && req.method() === "POST",
  );
  await form.getByRole("button", { name: "관측 추가", exact: true }).click();
  expect((await saved).postDataJSON()).toMatchObject({
    wine_id: id,
    source_url: secondUrl,
    score: 4.2,
    checked_on: today(),
    rating_scope: "UNKNOWN",
  });
  await expect(form.getByRole("status").last()).toHaveText(
    "외부 평점 관측을 추가했습니다.",
  );
  const records = page.locator("section").filter({
    has: page.getByRole("heading", { name: "외부 평점 기록", exact: true }),
  });
  await expect(records.locator(".record-row").first()).toContainText("★ 4.2");
  await expect(
    records.locator(".record-row").first().getByRole("link"),
  ).toHaveAttribute("href", secondUrl);
  await expect(records.getByText("★ 4.8", { exact: true })).toBeVisible();
  expect(lookups).toBe(0);
  await page.getByText("와인 정보 수정", { exact: true }).click();
  const edit = page
    .locator("details")
    .filter({ has: page.locator("summary", { hasText: "와인 정보 수정" }) });
  await expect(edit.locator(".vivino-picker")).toHaveCount(0);
  await edit.getByLabel("와인 이름 *", { exact: true }).fill(name + " 수정");
  const patched = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === `/api/wines/${id}` &&
      req.method() === "PATCH",
  );
  await edit.getByRole("button", { name: "와인 저장", exact: true }).click();
  const payload = (await patched).postDataJSON();
  expect(payload).not.toHaveProperty("vivino_url");
  expect(payload).not.toHaveProperty("vivino_observation");
  await expect(
    page.getByRole("heading", { name: name + " 수정", exact: true }),
  ).toBeVisible();
  await expect(records.locator(".record-row").first()).toContainText("★ 4.2");
  await page.goto("/wines");
  const card = page.locator(".wine-card").filter({ hasText: name + " 수정" });
  await expect(card).toContainText("4.2");
});

test("single search results require selection, URL changes clear the score, and failed saves preserve the draft", async ({
  page,
}, info) => {
  const id = await createWine(page, `Manual ${info.project.name}`);
  let mode = "single";
  await page.route("**/api/vivino-search", (route) =>
    mode === "error"
      ? route.fulfill({
          status: 429,
          json: { error: "무료 검색 한도에 도달했습니다." },
        })
      : route.fulfill({
          json: {
            candidates:
              mode === "empty"
                ? []
                : [{ title: "Cabernet Sauvignon", url: firstUrl }],
          },
        }),
  );
  await page.goto(`/wines/${id}`);
  const form = await openObservation(page);
  await form.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await expect(form.getByRole("button", { name: "이 상품 선택" })).toHaveCount(
    1,
  );
  await expect(form.getByLabel("Vivino URL", { exact: true })).toBeEmpty();
  await form.getByRole("button", { name: "이 상품 선택" }).click();
  await form.getByLabel("Vivino 점수", { exact: true }).fill("4.1");
  await form.getByRole("button", { name: "선택 해제" }).click();
  await expect(form.getByLabel("Vivino URL", { exact: true })).toBeEmpty();
  await expect(form.getByLabel("Vivino 점수", { exact: true })).toBeEmpty();
  mode = "empty";
  await form.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await expect(form.getByText(/검색 결과가 없습니다/)).toBeVisible();
  mode = "error";
  await form.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await expect(form.getByText("무료 검색 한도에 도달했습니다.")).toBeVisible();
  await form.getByLabel("Vivino URL", { exact: true }).fill(firstUrl);
  await form.getByLabel("Vivino 점수", { exact: true }).fill("4.1");
  await form.getByLabel("Vivino URL", { exact: true }).fill(secondUrl);
  await expect(form.getByLabel("Vivino 점수", { exact: true })).toBeEmpty();
  await form.getByLabel("Vivino 점수", { exact: true }).fill("4.3");
  await page.route("**/api/ratings", (route) =>
    route.fulfill({
      status: 503,
      json: { error: "일시적으로 저장하지 못했습니다." },
    }),
  );
  await form.getByRole("button", { name: "관측 추가", exact: true }).click();
  await expect(form.getByText("일시적으로 저장하지 못했습니다.")).toBeVisible();
  await expect(form.getByLabel("Vivino URL", { exact: true })).toHaveValue(
    secondUrl,
  );
  await expect(form.getByLabel("Vivino 점수", { exact: true })).toHaveValue(
    "4.3",
  );
  await page.unroute("**/api/ratings");
  await form.getByRole("button", { name: "관측 추가", exact: true }).click();
  await expect(page.getByText("★ 4.3", { exact: true })).toBeVisible();
  await expect(form.getByLabel("Vivino URL", { exact: true })).toBeEmpty();
  await expect(form.getByLabel("Vivino 점수", { exact: true })).toBeEmpty();
  await page.reload();
  await expect(page.getByText("★ 4.3", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("new wines and purchases use the observation form after saving, without a separate Vivino reference control", async ({
  page,
}, info) => {
  const name = `New Cabernet ${info.project.name}`;
  await page.goto("/wines/new");
  await expect(page.locator(".vivino-picker")).toHaveCount(0);
  await page.getByLabel("와인 이름 *", { exact: true }).fill(name);
  await page.getByLabel("종류", { exact: true }).selectOption("red");
  await page.getByRole("button", { name: "와인 저장", exact: true }).click();
  await expect(page).toHaveURL(/\/wines\/[0-9a-f-]+$/);
  const id = page.url().split("/").pop();
  const form = await openObservation(page);
  await expect(form.getByLabel("Vivino 검색어", { exact: true })).toHaveValue(
    name,
  );
  await form.getByLabel("Vivino URL", { exact: true }).fill(firstUrl);
  await form.getByLabel("Vivino 점수", { exact: true }).fill("4.4");
  await form.getByRole("button", { name: "관측 추가", exact: true }).click();
  await expect(page.getByText("★ 4.4", { exact: true })).toBeVisible();
  await page.goto(`/purchases/new?wine=${id}`);
  await expect(page.locator(".vivino-picker")).toHaveCount(0);
  await page.getByLabel("품목 1 금액", { exact: true }).fill("10000");
  await page.getByRole("button", { name: "구매 저장", exact: true }).click();
  await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]+$/);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(`/wines/${id}`);
  await expect(page.getByText("★ 4.4", { exact: true })).toBeVisible();
});
