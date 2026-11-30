import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }, info) => {
  await page.route("**/api/vivino-observation", (route) => {
    const { url } = route.request().postDataJSON();
    return route.fulfill({
      json: {
        observation: {
          source_url: url,
          score: url.endsWith("1182890") ? 4.1 : 3.9,
          checked_on: "2026-11-29",
        },
        title: "Test Vivino Product",
      },
    });
  });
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

test("owner selects a Vivino candidate, saves without a fabricated rating and can replace or clear the reference", async ({
  page,
}, info) => {
  let calls = 0;
  const name = `Vivino Test ${info.project.name}`;
  await page.route("**/api/vivino-search", (route) => {
    calls++;
    expect(route.request().postDataJSON()).toEqual({ q: name });
    return route.fulfill({
      json: {
        candidates: [
          {
            title: "Example Sauvignon Blanc",
            url: "https://www.vivino.com/w/1182890",
          },
          {
            title: "Example Other Blanc",
            url: "https://www.vivino.com/w/1655",
          },
        ],
      },
    });
  });
  await page.goto("/purchases/new");
  const picker = page.locator(".purchase-line .vivino-picker").first();
  await page.getByLabel("영수증 상품명", { exact: true }).fill(name);
  expect(calls).toBe(0);
  await picker.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await expect(
    page.getByRole("list", { name: "Vivino 상품 후보" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "선택됨" })).toHaveCount(0);
  await page.getByRole("button", { name: "이 상품 선택" }).first().click();
  await expect(page.getByRole("button", { name: "선택됨" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await picker.getByRole("button", { name: "선택 없이 계속" }).click();
  await expect(page.getByText("선택한 링크:", { exact: false })).toHaveCount(0);
  await picker.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await page.getByRole("button", { name: "이 상품 선택" }).nth(1).click();
  await picker.screenshot({
    path: `test-results/vivino-picker-${info.project.name}.png`,
  });
  await page.getByLabel("품목 1 금액", { exact: true }).fill("10000");
  const saved = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/purchases" &&
      req.method() === "POST",
  );
  await page.getByRole("button", { name: "구매 저장", exact: true }).click();
  expect((await saved).postDataJSON().lines[0].wines[0].vivino_url).toBe(
    "https://www.vivino.com/w/1655",
  );
  await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]+$/);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Vivino 상품 보기 ↗", exact: true }),
  ).toHaveAttribute("href", "https://www.vivino.com/w/1655");
  await expect(page.getByText("★ 3.9", { exact: true })).toBeVisible();
  await expect(
    page.getByText("선택한 Vivino 상품 관측 · 빈티지 범위 미확인"),
  ).toBeVisible();
  await page.getByText("와인 정보 수정", { exact: true }).click();
  await page.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await page.getByRole("button", { name: "이 상품 선택" }).first().click();
  await expect(page.getByText(/외부 관측 평점: 4.1/)).toBeVisible();
  await page.getByRole("button", { name: "와인 저장", exact: true }).click();
  await expect(page.getByText("★ 4.1", { exact: true })).toBeVisible();
  await expect(
    page.getByText("선택한 Vivino 상품 관측 · 빈티지 범위 미확인"),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "선택 없이 계속" }).click();
  await page.getByRole("button", { name: "와인 저장", exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Vivino 상품 보기 ↗", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("single candidates still need selection; empty results, quota errors and changed wines preserve manual purchase entry", async ({
  page,
}) => {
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
                : [
                    {
                      title: "Single product",
                      url: "https://www.vivino.com/w/1655",
                    },
                  ],
          },
        }),
  );
  await page.goto("/purchases/new");
  const picker = page.locator(".purchase-line .vivino-picker").first();
  await page
    .getByLabel("영수증 상품명", { exact: true })
    .fill("Single Test Wine");
  await picker.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await expect(page.getByRole("button", { name: "이 상품 선택" })).toHaveCount(
    1,
  );
  await expect(page.getByRole("button", { name: "선택됨" })).toHaveCount(0);
  await page.getByRole("button", { name: "이 상품 선택" }).click();
  await page
    .getByLabel("저장할 와인명", { exact: true })
    .fill("Changed Test Wine");
  await expect(page.getByText("선택한 링크:", { exact: false })).toHaveCount(0);
  mode = "empty";
  await picker.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await expect(page.getByText(/검색 결과가 없습니다/)).toBeVisible();
  mode = "error";
  await picker.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await expect(page.getByText("무료 검색 한도에 도달했습니다.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "구매 저장", exact: true }),
  ).toBeEnabled();
});

test("new direct wine registration and existing-wine purchases save manually confirmed scores when lookup is blocked", async ({
  page,
}, info) => {
  const name = `Manual Vivino ${info.project.name}`;
  await page.route("**/api/vivino-search", (route) =>
    route.fulfill({
      json: {
        candidates: [{ title: name, url: "https://www.vivino.com/w/1182890" }],
      },
    }),
  );
  await page.route("**/api/vivino-observation", (route) =>
    route.fulfill({
      json: {
        observation: {
          source_url: "https://www.vivino.com/w/1182890",
          score: null,
          checked_on: null,
        },
        title: null,
      },
    }),
  );
  await page.goto("/wines/new");
  await page.getByLabel("와인 이름 *", { exact: true }).fill(name);
  await page.getByLabel("종류", { exact: true }).selectOption("white");
  await page.getByRole("button", { name: "Vivino 링크 찾기" }).click();
  await page.getByRole("button", { name: "이 상품 선택" }).click();
  await expect(page.getByText(/외부 관측 평점: 미확인/)).toBeVisible();
  await page
    .getByLabel("Vivino에서 직접 확인한 평점 (선택)", { exact: true })
    .fill("4.2");
  await page.getByRole("button", { name: "와인 저장", exact: true }).click();
  await expect(page).toHaveURL(/\/wines\/[0-9a-f-]+$/);
  const id = page.url().split("/").pop();
  await expect(page.getByText("★ 4.2", { exact: true })).toBeVisible();
  await page.goto(`/purchases/new?wine=${id}`);
  await page
    .locator(".purchase-line .vivino-picker")
    .getByRole("button", { name: "Vivino 링크 찾기" })
    .click();
  await page.getByRole("button", { name: "이 상품 선택" }).click();
  await expect(page.getByText(/외부 관측 평점: 미확인/)).toBeVisible();
  await page
    .getByLabel("Vivino에서 직접 확인한 평점 (선택)", { exact: true })
    .fill("4.3");
  await page.getByLabel("품목 1 금액", { exact: true }).fill("10000");
  await page.getByRole("button", { name: "구매 저장", exact: true }).click();
  await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]+$/);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(`/wines/${id}`);
  await expect(page.getByText("★ 4.3", { exact: true })).toBeVisible();
  await expect(
    page.getByText("선택한 Vivino 상품 관측 · 빈티지 범위 미확인"),
  ).toHaveCount(1);
});
