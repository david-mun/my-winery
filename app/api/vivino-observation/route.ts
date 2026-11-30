import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, requireUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { assertOrigin, fail } from "@/lib/http";
import { readBody } from "@/lib/request-body";
import { vivinoReference } from "@/lib/vivino";
import { observeVivino } from "@/lib/vivino-observation";
export const runtime = "nodejs";
export const maxDuration = 15;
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
      throw new AppError(400, "Vivino 상품 주소를 확인해 주세요.");
    }
    const { url } = z
      .object({ url: vivinoReference.unwrap().unwrap() })
      .strict()
      .parse(raw);
    const { data, error } = await adminClient().rpc("consume_rate_limit", {
      bucket: `vivino-observation:minute:${user.id}`,
      max_hits: 10,
      window_seconds: 60,
    });
    if (error)
      throw new AppError(503, "평점 확인 사용량을 확인하지 못했습니다.");
    if (!data)
      throw new AppError(
        429,
        "평점 확인 요청이 많습니다. 링크를 선택한 뒤 평점은 미확인으로 저장할 수 있습니다.",
      );
    response = NextResponse.json(await observeVivino(url, req.signal));
  } catch (error) {
    response = fail(error);
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
