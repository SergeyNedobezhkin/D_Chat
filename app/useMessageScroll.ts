"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import { isFollowingMessages, messageScrollTarget, type ScrollSnapshot } from "./message-scroll-state";

export function useMessageScroll(
  conversationId: string,
  messages: readonly { id: string; own?: boolean }[],
  filter: string,
  enabled: boolean,
) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const previous = useRef<ScrollSnapshot | null>(null);
  const positions = useRef(new Map<string, ScrollSnapshot>());
  const previousNode = useRef<HTMLDivElement | null>(null);
  const firstId = messages[0]?.id;
  const lastId = messages.at(-1)?.id;
  const lastOwn = messages.at(-1)?.own === true;
  const count = messages.length;

  const recordScroll = useCallback(() => {
    const node = viewportRef.current;
    const snapshot = previous.current;
    if (!node || !snapshot) return;
    snapshot.top = node.scrollTop;
    snapshot.height = node.scrollHeight;
    snapshot.viewport = node.clientHeight;
    snapshot.following = isFollowingMessages(snapshot.top, snapshot.height, snapshot.viewport);
    if (!snapshot.filter) positions.current.set(snapshot.conversationId, { ...snapshot });
  }, []);

  useLayoutEffect(() => {
    const node = viewportRef.current;
    if (!enabled || !node) return;
    const next: ScrollSnapshot = { conversationId, filter, firstId, lastId, count,
      top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight, following: true };
    const prior = previous.current;
    const returning = prior?.conversationId !== conversationId || previousNode.current !== node;
    const saved = positions.current.get(conversationId);
    let target = messageScrollTarget(prior, next, lastOwn);
    if ((returning || (prior?.filter && !filter)) && saved) {
      target = saved.following ? node.scrollHeight - node.clientHeight : saved.top;
    }
    if (target !== null) node.scrollTop = target;
    previous.current = next;
    previousNode.current = node;
    recordScroll();
  }, [conversationId, filter, firstId, lastId, count, lastOwn, enabled, recordScroll]);

  useLayoutEffect(() => {
    const node = viewportRef.current;
    const content = contentRef.current;
    if (!enabled || !node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      // Images, videos, keyboard and viewport changes should follow only when
      // the reader was already at the bottom, never interrupt reading history.
      if (previous.current?.following && !previous.current.filter) node.scrollTop = node.scrollHeight;
      recordScroll();
    });
    observer.observe(node);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [conversationId, enabled, recordScroll]);

  return { viewportRef, contentRef, onScroll: recordScroll };
}
