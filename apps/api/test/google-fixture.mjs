export async function googleFixture(data) {
  const response = await fetch("http://127.0.0.1:3026/fixture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw Error("Google fixture unavailable");
  return (await response.json()).code;
}
