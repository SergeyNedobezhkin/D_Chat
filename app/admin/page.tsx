import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireViewer } from "@/lib/server/auth";
import { ensureD1Schema } from "@/lib/server/schema-init";
import { getChatGPTUser } from "../chatgpt-auth";
import { NestAdmin } from "./NestAdmin";
import { AdminConsole } from "./AdminConsole";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Центр управления",
  description: "Административная консоль DChat.",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function AdminPage() {
  if (process.env.DCHAT_UI_BACKEND === "nestjs" && !(await getChatGPTUser())) {
    return <NestAdmin apiOrigin={process.env.DCHAT_NEST_API_ORIGIN}
      organizationSlug={process.env.DCHAT_NEST_ORGANIZATION_SLUG} />;
  }
  let canOpenAdmin = false;
  try {
    await ensureD1Schema();
    const requestHeaders = new Headers(await headers());
    const viewer = await requireViewer(
      new Request("http://dchat.local/admin", { headers: requestHeaders }),
    );
    canOpenAdmin =
      viewer.accountType === "internal" &&
      (viewer.role === "owner" || viewer.role === "admin");
  } catch {
    canOpenAdmin = false;
  }
  if (!canOpenAdmin) redirect("/");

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
