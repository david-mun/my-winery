"use client";
import { useId, useRef, useState, useEffect } from "react";
import { Button } from "./ui/button";
import { vivinoProductUrl, type VivinoCandidate } from "@/lib/vivino";

export function VivinoPicker({
  name,
  value,
  onChange,
  onBusyChange,
  disabled = false,
}: {
  name: string;
  value?: string | null;
  onChange: (url: string) => void;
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
          : "검색 결과가 없습니다. 검색어를 바꾸거나 Vivino URL을 직접 입력하세요.",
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
      <legend>Vivino URL 검색</legend>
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
        검색 버튼을 누르면 와인명만 Tavily에 전송합니다. 맞는 상품을 선택한 뒤
        Vivino 페이지에서 확인한 평점을 아래에 입력하세요.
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
                  onClick={() => {
                    onChange(c.url);
                    setMessage(
                      "상품을 선택했습니다. 링크에서 평점을 확인해 입력한 뒤 관측을 추가하세요.",
                    );
                  }}
                  disabled={busy}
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
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          controller.current?.abort();
          setWorking(false);
          onChange("");
          setCandidates([]);
          setMessage("선택을 해제했습니다. 검색하거나 URL을 직접 입력하세요.");
        }}
      >
        선택 해제
      </Button>
    </fieldset>
  );
}
