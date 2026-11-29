import "server-only";
import { AppError } from "./app-error";
import { readBody } from "./request-body";
import { vivinoCandidates } from "./vivino";

export function tavilyKey() {
  const key = process.env.TAVILY_API_KEY?.trim();
  if (!key || process.env.TAVILY_SEARCH_ENABLED === "false")
    throw new AppError(
      503,
      "Vivino 검색이 설정되지 않았습니다. 링크 없이 저장할 수 있습니다.",
    );
  return key;
}
export function hasFreeSearchCredit(value: unknown) {
  const account = (value as { account?: Record<string, unknown> } | null)
    ?.account;
  if (!account) return false;
  return (
    ["researcher", "free"].includes(
      String(account.current_plan).toLowerCase(),
    ) &&
    (account.paygo_limit === 0 || account.paygo_limit === null) &&
    account.paygo_usage === 0 &&
    typeof account.plan_usage === "number" &&
    typeof account.plan_limit === "number" &&
    account.plan_usage >= 0 &&
    account.plan_usage < Math.min(account.plan_limit, 990)
  );
}
export async function searchVivino(query: string, signal: AbortSignal) {
  const key = tavilyKey();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(18000)]);
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
  try {
    // Fail closed if the key is paid, PAYG is enabled or account usage is unavailable.
    const usage = await fetch("https://api.tavily.com/usage", {
      headers,
      signal: timeout,
      cache: "no-store",
      redirect: "error",
    });
    if (!usage.ok)
      throw new AppError(
        503,
        "무료 검색 한도를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.",
      );
    const account = JSON.parse(
      new TextDecoder().decode(await readBody(usage, 16000)),
    );
    if (!hasFreeSearchCredit(account))
      throw new AppError(
        429,
        "무료 검색을 사용할 수 없습니다. 무료 플랜·자동 과금 설정·남은 한도를 확인해 주세요. 링크 없이 저장할 수 있습니다.",
      );
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers,
      signal: timeout,
      redirect: "error",
      cache: "no-store",
      body: JSON.stringify({
        query,
        search_depth: "basic",
        auto_parameters: false,
        include_domains: ["vivino.com"],
        max_results: 5,
        include_answer: false,
        include_raw_content: false,
        include_images: false,
      }),
    });
    if (!response.ok)
      throw new AppError(
        [429, 432, 433].includes(response.status) ? 429 : 503,
        "Vivino 검색을 사용할 수 없습니다. 잠시 후 다시 시도하거나 링크 없이 저장해 주세요.",
      );
    return vivinoCandidates(
      JSON.parse(
        new TextDecoder().decode(await readBody(response, 256 * 1024)),
      ),
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      503,
      "Vivino 검색에 연결하지 못했습니다. 링크 없이 저장할 수 있습니다.",
    );
  }
}
