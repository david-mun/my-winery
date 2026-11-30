"use client";
import { useId, useRef, useState, useEffect } from "react";
import { Button } from "./ui/button";
import {
  vivinoProductUrl,
  vivinoObservation,
  type VivinoCandidate,
  type VivinoObservation,
} from "@/lib/vivino";
import { today } from "@/lib/domain";

export function VivinoPicker({
  name,
  value,
  observation,
  onChange,
  onBusyChange,
  disabled = false,
}: {
  name: string;
  value?: string | null;
  observation?: VivinoObservation;
  onChange: (url: string | undefined, observation?: VivinoObservation) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState(name);
  const [candidates, setCandidates] = useState<VivinoCandidate[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const working = useRef(false);
  function setWorking(next: boolean) {
    if (working.current !== next) {
      working.current = next;
      onBusyChange?.(next);
    }
    setBusy(next);
  }
  useEffect(
    () => () => {
      controller.current?.abort();
      if (working.current) onBusyChange?.(false);
    },
    [onBusyChange],
  );
  async function choose(url: string) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const unknown = { source_url: url, score: null, checked_on: null };
    onChange(url, unknown);
    setWorking(true);
    setMessage("선택한 페이지의 평점을 확인하는 중…");
    try {
      const res = await fetch("/api/vivino-observation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal: current.signal,
      });
      if (!res.ok) throw new Error();
      const result = vivinoObservation.parse((await res.json()).observation);
      if (current.signal.aborted) return;
      if (result.source_url !== url) throw new Error("SOURCE_MISMATCH");
      onChange(url, result);
      setMessage(
        result.score === null
          ? "평점을 확인하지 못했습니다. URL은 외부 평점 기록에 미확인으로 저장됩니다."
          : "URL과 평점을 확인했습니다. 저장 버튼을 눌러 외부 평점 기록에 반영하세요.",
      );
    } catch {
      if (!current.signal.aborted)
        setMessage(
          "평점을 확인하지 못했습니다. URL은 외부 평점 기록에 미확인으로 저장됩니다.",
        );
    } finally {
      if (!current.signal.aborted) setWorking(false);
    }
  }
  async function search() {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setWorking(true);
    setCandidates([]);
    setMessage("");
    try {
      const res = await fetch("/api/vivino-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: query.trim() }),
        signal: current.signal,
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error ?? "검색에 실패했습니다.");
      if (current.signal.aborted) return;
      const found = (result.candidates as VivinoCandidate[]).filter((c) =>
        vivinoProductUrl(c.url),
      );
      setCandidates(found);
      setMessage(
        found.length
          ? "라벨과 비교해 맞는 상품을 선택하세요. 한 개여도 자동 선택하지 않습니다."
          : "검색 결과가 없습니다. 검색어를 바꾸거나 링크 없이 계속하세요.",
      );
    } catch (error) {
      if (!current.signal.aborted)
        setMessage(
          error instanceof Error ? error.message : "검색하지 못했습니다.",
        );
    } finally {
      if (!current.signal.aborted) setWorking(false);
    }
  }
  return (
    <fieldset className="vivino-picker" disabled={disabled}>
      <legend>Vivino 참고 링크</legend>
      <label htmlFor={id}>Vivino 검색어</label>
      <div className="vivino-search-row">
        <input
          id={id}
          value={query}
          maxLength={300}
          onChange={(e) => {
            controller.current?.abort();
            setWorking(false);
            setQuery(e.target.value);
            setCandidates([]);
            setMessage("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (
                !e.nativeEvent.isComposing &&
                !busy &&
                query.trim().length >= 2
              )
                void search();
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={busy || query.trim().length < 2}
          onClick={() => void search()}
        >
          {busy ? "검색 중…" : "Vivino 링크 찾기"}
        </Button>
      </div>
      <small>
        검색 버튼을 누르면 와인명만 Tavily에 전송합니다. 상품을 선택하면 공개
        페이지의 평점을 확인하고 저장 시 외부 평점 기록에 반영합니다.
      </small>
      <p role="status">{message}</p>
      {!!candidates.length && (
        <ul aria-label="Vivino 상품 후보">
          {candidates.map((c) => (
            <li key={c.url}>
              <strong>{c.title}</strong>
              <div className="form-actions">
                <a
                  className="text-link"
                  href={c.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Vivino에서 확인 ↗
                </a>
                <Button
                  type="button"
                  variant={value === c.url ? "default" : "outline"}
                  aria-pressed={value === c.url}
                  onClick={() => void choose(c.url)}
                >
                  {value === c.url ? "선택됨" : "이 상품 선택"}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {value && vivinoProductUrl(value) && (
        <p>
          선택한 링크:{" "}
          <a
            className="text-link"
            href={value}
            target="_blank"
            rel="noopener noreferrer"
          >
            Vivino 상품 확인 ↗
          </a>
        </p>
      )}
      {observation && observation.source_url === value && (
        <p>
          외부 관측 평점:{" "}
          {observation.score === null
            ? "미확인"
            : `${observation.score.toFixed(1)} / 5`}{" "}
          · {observation.checked_on ?? "확인일 미상"} · 빈티지 범위 미확인
        </p>
      )}
      {value && (
        <label htmlFor={`${id}-rating`}>
          Vivino에서 직접 확인한 평점 (선택)
          <input
            id={`${id}-rating`}
            aria-label="Vivino에서 직접 확인한 평점 (선택)"
            type="number"
            min="0"
            max="5"
            step="0.1"
            disabled={busy}
            value={observation?.score ?? ""}
            placeholder="조회되지 않으면 페이지에서 확인 후 입력"
            onChange={(e) => {
              const score =
                e.target.value === "" ? null : Number(e.target.value);
              onChange(value, {
                source_url: value,
                score,
                checked_on: score === null ? null : today(),
              });
            }}
          />
          <small>
            자동 조회가 안 되면 위 링크에서 직접 확인해 입력하세요. 비워두면
            평점 미확인으로 저장합니다.
          </small>
        </label>
      )}
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          controller.current?.abort();
          setWorking(false);
          onChange(undefined);
          setCandidates([]);
          setMessage("링크를 선택하지 않고 계속합니다.");
        }}
      >
        선택 없이 계속
      </Button>
    </fieldset>
  );
}
