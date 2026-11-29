"use client";
import { useId, useRef, useState, useEffect } from "react";
import { Button } from "./ui/button";
import { vivinoProductUrl, type VivinoCandidate } from "@/lib/vivino";

export function VivinoPicker({
  name,
  value,
  onChange,
  disabled = false,
}: {
  name: string;
  value?: string | null;
  onChange: (url: string | undefined) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState(name);
  const [candidates, setCandidates] = useState<VivinoCandidate[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function search() {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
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
      if (!current.signal.aborted) setBusy(false);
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
            setBusy(false);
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
        검색 버튼을 누르면 와인명만 Tavily에 전송합니다. 링크 선택은 평점이나
        와인명을 변경하지 않습니다.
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
                      "링크를 선택했습니다. 저장 버튼을 눌러 반영하세요.",
                    );
                  }}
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
          setBusy(false);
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
