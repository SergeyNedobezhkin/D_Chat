import type { Metadata } from "next";
import { InviteOnboarding } from "./InviteOnboarding";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Принять приглашение",
  description: "Подключение к рабочему пространству DChat.",
  referrer: "no-referrer",
  robots: {
    index: false,
    follow: false,
    noarchive: true,
    nosnippet: true,
  },
};

export default function InvitePage() {
  return (
    <InviteOnboarding
      backend={process.env.DCHAT_UI_BACKEND}
      apiOrigin={process.env.DCHAT_NEST_API_ORIGIN}
      organizationSlug={process.env.DCHAT_NEST_ORGANIZATION_SLUG}
    />
  );
}
