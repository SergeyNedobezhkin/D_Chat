export type ScrollSnapshot = {
  conversationId: string;
  filter: string;
  firstId?: string;
  lastId?: string;
  count: number;
  top: number;
  height: number;
  viewport: number;
  following: boolean;
};

export function isFollowingMessages(top: number, height: number, viewport: number): boolean {
  return height - viewport - top <= 80;
}

/** null means leave the user's native scroll position untouched. */
export function messageScrollTarget(
  previous: ScrollSnapshot | null,
  next: ScrollSnapshot,
  lastOwn: boolean,
): number | null {
  const end = Math.max(0, next.height - next.viewport);
  if (!previous || previous.conversationId !== next.conversationId) return end;
  if (previous.filter !== next.filter) return next.filter ? 0 : Math.min(previous.top, end);
  if (next.filter) return null;
  if (next.count > previous.count && previous.firstId && next.firstId !== previous.firstId && next.lastId === previous.lastId) {
    return Math.max(0, previous.top + next.height - previous.height);
  }
  if (previous.following || (next.count > previous.count && next.lastId !== previous.lastId && lastOwn)) return end;
  return null;
}
