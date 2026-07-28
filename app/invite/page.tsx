import type { Metadata } from "next";
import { InviteOnboarding } from "./InviteOnboarding";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Принять приглашение",
  description: "Безопасное подключение к рабочему пространству D_Chat.",
  referrer: "no-referrer",
  robots: {
    index: false,
    follow: false,
    noarchive: true,
    nosnippet: true,
  },
};

export default function InvitePage() {
  return <InviteOnboarding />;
}
