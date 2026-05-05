import "dotenv/config";

const TRIGGER_PATH = "/start-call";

interface Args {
  to: string;
  codec: "pcmu" | "l16";
}

function parseArgs(argv: string[]): Args {
  // Two supported shapes:
  //   pnpm call +1...                            (defaults to pcmu)
  //   pnpm call +1... --codec l16                (or --codec=l16)
  let to: string | undefined;
  let codec: "pcmu" | "l16" = "pcmu";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--codec") {
      const val = argv[++i];
      if (val !== "pcmu" && val !== "l16") {
        throw new Error(`--codec must be "pcmu" or "l16"`);
      }
      codec = val;
    } else if (arg.startsWith("--codec=")) {
      const val = arg.slice("--codec=".length);
      if (val !== "pcmu" && val !== "l16") {
        throw new Error(`--codec must be "pcmu" or "l16"`);
      }
      codec = val;
    } else if (!to) {
      to = arg;
    }
  }
  if (!to) throw new Error("missing phone number");
  return { to, codec };
}

async function main(): Promise<void> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error("usage: pnpm call +1XXXXXXXXXX [--codec pcmu|l16]");
    process.exit(1);
  }
  if (!/^\+\d{6,15}$/.test(args.to)) {
    console.error(`"${args.to}" is not E.164. Expected format: +13125550123`);
    process.exit(1);
  }
  const port = process.env.PORT ?? "3000";
  const baseUrl = process.env.LOCAL_TRIGGER_URL ?? `http://127.0.0.1:${port}`;
  const res = await fetch(`${baseUrl}${TRIGGER_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: args.to, codec: args.codec }),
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
