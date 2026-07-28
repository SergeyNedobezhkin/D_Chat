import { getChatGPTUser } from "./chatgpt-auth";
import { chatGPTSignOutPath } from "./chatgpt-auth";
import { DChatExperience } from "./DChatExperience";

export const dynamic = "force-dynamic";

export default async function Home() {
  const authenticatedUser = await getChatGPTUser();

  return (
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
    />
  );
}
