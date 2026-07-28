import type { Metadata } from "next";
import { getChatGPTUser } from "../chatgpt-auth";
import { AdminConsole } from "./AdminConsole";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Центр управления",
  description: "Административная консоль безопасности и управления D_Chat.",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function AdminPage() {
  const sitesUser = await getChatGPTUser();

  return (
    <AdminConsole
      initialViewer={
        sitesUser
          ? {
              displayName: sitesUser.displayName,
              email: sitesUser.email,
            }
          : null
      }
    />
  );
}
