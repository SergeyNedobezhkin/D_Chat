export async function githubFixture(data) {
  const response = await fetch("http://127.0.0.1:3027/fixture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw Error("GitHub fixture unavailable");
  return (await response.json()).code;
}
