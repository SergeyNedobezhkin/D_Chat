"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { BackendAdapter } from "./backend";

export const MediaContext = createContext<BackendAdapter["mediaRequest"]>(undefined);

// Fetch only when the item approaches the viewport. The token stays in the adapter.
export function PrivateMedia({ src, children, fallback = null }: {
  src?: string | null;
  children: (url: string) => ReactNode;
  fallback?: ReactNode;
}) {
  const request = useContext(MediaContext);
  if (!src) return fallback;
  if (!request || !src.startsWith("/api/v1/")) return children(src);
  return <PrivateBlob key={src} src={src} request={request} fallback={fallback}>{children}</PrivateBlob>;
}

function PrivateBlob({ src, request, fallback, children }: {
  src: string;
  request: NonNullable<BackendAdapter["mediaRequest"]>;
  fallback: ReactNode;
  children: (url: string) => ReactNode;
}) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const placeholder = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    let local = "";
    async function load() {
      try {
        const response = await request(src, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        local = URL.createObjectURL(blob);
        setUrl(local);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        void load();
      }
    }, {rootMargin: "200px"});
    if (placeholder.current) observer.observe(placeholder.current);
    return () => {
      controller.abort();
      observer.disconnect();
      if (local) URL.revokeObjectURL(local);
    };
  }, [src, request]);
  if (failed) return fallback ?? <span role="status">Файл недоступен</span>;
  return url ? children(url) : <span ref={placeholder} aria-busy="true">{fallback ?? "Загрузка…"}</span>;
}
