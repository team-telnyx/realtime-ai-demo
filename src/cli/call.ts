import "dotenv/config";

const TRIGGER_PATH = "/start-call";

async function main(): Promise<void> {
  const target = process.argv[2];
  if (!target) {
    console.error("usage: pnpm call +1XXXXXXXXXX");
    process.exit(1);
  }
  if (!/^\+\d{6,15}$/.test(target)) {
    console.error(`"${target}" is not E.164. Expected format: +13125550123`);
    process.exit(1);
  }
  const port = process.env.PORT ?? "8080";
  const baseUrl = process.env.LOCAL_TRIGGER_URL ?? `http://127.0.0.1:${port}`;
  const res = await fetch(`${baseUrl}${TRIGGER_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: target }),
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`server returned ${res.status}: ${text}`);
    process.exit(1);
  }
  console.log(text);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
