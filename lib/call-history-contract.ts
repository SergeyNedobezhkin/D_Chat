export type CallHistoryDirection = "incoming" | "outgoing";

export type CallHistoryOutcome =
  | "ongoing"
  | "completed"
  | "missed"
  | "unanswered";

export type CallHistoryItem = {
  id: string;
  conversation: {
    id: string;
    title: string;
    kind: "direct" | "group" | "channel" | "customer";
  };
  peer: {
    userId: string;
    displayName: string;
    avatarUrl: string | null;
  };
  mode: "audio" | "video";
  status: "ringing" | "active" | "ended" | "expired";
  direction: CallHistoryDirection;
  outcome: CallHistoryOutcome;
  startedAt: string;
  joinedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
};

export type CallHistoryPage = {
  calls: CallHistoryItem[];
  cursor: string | null;
  hasMore: boolean;
};

export type CallHistoryDirectionFilter = CallHistoryDirection | "all";
export type CallHistoryOutcomeFilter = CallHistoryOutcome | "all";
