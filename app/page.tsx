import { getChatGPTUser } from "./chatgpt-auth";
import { DChatShell } from "./DChatShell";

export const dynamic = "force-dynamic";

export default async function Home() {
  const authenticatedUser = await getChatGPTUser();

  return (
    <DChatShell
      currentUser={{
        name: authenticatedUser?.fullName ?? "Артём Петров",
        email: authenticatedUser?.email ?? "a.petrov@d-group.ru",
      }}
    />
  );
}
