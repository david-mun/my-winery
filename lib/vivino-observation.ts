import "server-only";
import { readBody } from "./request-body";
import { today } from "./domain";
import {
  publicVivinoRating,
  vivinoProductUrl,
  type VivinoObservation,
} from "./vivino";

export async function observeVivino(
  value: string,
  signal: AbortSignal,
): Promise<{ observation: VivinoObservation; title: string | null }> {
  const canonical = vivinoProductUrl(value);
  if (!canonical) throw new Error("INVALID_VIVINO_URL");
  const unknown = {
    observation: { source_url: canonical, score: null, checked_on: null },
    title: null,
  };
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  let url = canonical;
  try {
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetch(url, {
        headers: { Accept: "text/html" },
        cache: "no-store",
        redirect: "manual",
        signal: timeout,
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get("location");
        await res.body?.cancel();
        if (!location) return unknown;
        const next = new URL(location, url);
        if (
          vivinoProductUrl(next.href) !== canonical ||
          next.searchParams.has("year") ||
          next.searchParams.has("vintage")
        )
          return unknown;
        url = next.href;
        continue;
      }
      if (!res.ok || !res.headers.get("content-type")?.includes("text/html")) {
        await res.body?.cancel();
        return unknown;
      }
      const rating = publicVivinoRating(
        new TextDecoder().decode(await readBody(res, 2 * 1024 * 1024)),
        canonical,
      );
      return rating
        ? {
            observation: {
              source_url: canonical,
              score: rating.score,
              checked_on: today(),
            },
            title: rating.title,
          }
        : unknown;
    }
  } catch {
    /* No retries or bypass for protected/blocked pages. */
  }
  return unknown;
}
