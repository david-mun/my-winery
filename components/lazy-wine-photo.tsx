"use client";

/* eslint-disable @next/next/no-img-element -- private media bypasses the shared image optimizer. */
import { useEffect, useRef, useState, type ReactNode } from "react";

export function LazyWinePhoto({
  src,
  alt,
  className,
  children,
}: {
  src: string;
  alt: string;
  className: string;
  children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);

  useEffect(() => {
    const target = frame.current;
    if (!target) return;
    if (typeof IntersectionObserver === "undefined") {
      const id = requestAnimationFrame(() => setNearViewport(true));
      return () => cancelAnimationFrame(id);
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setNearViewport(true);
        observer.disconnect();
      },
      { rootMargin: "240px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  const image = (
    <img
      className="wine-photo"
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
    />
  );
  return (
    <div className={className} ref={frame}>
      {nearViewport ? image : children}
      <noscript>{image}</noscript>
    </div>
  );
}
