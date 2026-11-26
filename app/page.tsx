import { getChatGPTUser } from "./chatgpt-auth";
import { chatGPTSignOutPath } from "./chatgpt-auth";
import { AppErrorBoundary } from "./AppErrorBoundary";
import { DChatExperience } from "./DChatExperience";

export const dynamic = "force-dynamic";

export default async function Home() {
  const authenticatedUser = await getChatGPTUser();

  return (
    <AppErrorBoundary>
      <DChatExperience
        platformUser={
          authenticatedUser
            ? {
                displayName: authenticatedUser.displayName,
                email: authenticatedUser.email,
              }
            : null
        }
        platformSignOutPath={chatGPTSignOutPath("/")}
        backend={process.env.DCHAT_UI_BACKEND}
      />
    </AppErrorBoundary>
  );
}
