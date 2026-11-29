import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, requireUser } from "@/lib/auth";
import { assertOrigin, fail } from "@/lib/http";
import { readBody } from "@/lib/request-body";
import { adminClient } from "@/lib/supabase/admin";
import { searchVivino, tavilyKey } from "@/lib/tavily";

export const runtime = "nodejs";
export const maxDuration = 30;
async function consume(bucket: string, max: number, seconds: number) {
  const { data, error } = await adminClient().rpc("consume_rate_limit", {
    bucket,
    max_hits: max,
    window_seconds: seconds,
  });
  if (error) throw new AppError(503, "검색 사용량을 확인하지 못했습니다.");
  if (!data)
    throw new AppError(
      429,
      "검색 한도에 도달했습니다. 링크 없이 저장하거나 나중에 다시 시도해 주세요.",
    );
}
export async function POST(req: Request) {
  let response: Response;
  try {
    assertOrigin(req);
    const { user } = await requireUser();
    const bytes = await readBody(req, 2048);
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new AppError(400, "검색할 와인명을 입력해 주세요.");
    }
    const { q } = z
      .object({
        q: z
          .string()
          .trim()
          .min(2)
          .max(300)
          .regex(/^[^\r\n]+$/),
      })
      .strict()
      .parse(raw);
    tavilyKey();
    await consume(`vivino:minute:${user.id}`, 5, 60);
    await consume(`vivino:day:${user.id}`, 30, 86400);
    const month = new Date().toISOString().slice(0, 7);
    await consume(`vivino:month:${month}`, 900, 32 * 86400);
    response = NextResponse.json({
      candidates: await searchVivino(q, req.signal),
    });
  } catch (error) {
    response = fail(error);
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
