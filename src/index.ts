import { loadConfig } from "./config.js";
import { AppServer, WEBHOOK_PATH, TRIGGER_PATH } from "./server.js";
import { startNgrok } from "./ngrok.js";
import { log } from "./log.js";

async function main(): Promise<void> {
  const cfg = loadConfig();
  const server = new AppServer(cfg);
  await server.listen();

  const tunnel = await startNgrok({
    authtoken: cfg.ngrok.authtoken,
    port: cfg.port,
    domain: cfg.ngrok.domain,
  });
  server.setPublicUrl(tunnel.url);

  log("app", "");
  log("app", "===================================================================");
  log("app", `Public URL:        ${tunnel.url}`);
  log("app", `Telnyx webhook:    ${tunnel.url}${WEBHOOK_PATH}`);
  log("app", `Trigger a call:    pnpm call +1XXXXXXXXXX`);
  log("app", `Or curl directly:  curl -XPOST ${tunnel.url}${TRIGGER_PATH} \\`);
  log("app", `                        -H 'content-type: application/json' \\`);
  log("app", `                        -d '{"to":"+1XXXXXXXXXX"}'`);
  log("app", "===================================================================");
  log("app", "");
  log("app", "Configure your Telnyx Call Control App's webhook URL to the value above,");
  log("app", "then run `pnpm call <number>` to place a test call.");

  const shutdown = async () => {
    log("app", "shutting down…");
    await tunnel.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error("fatal:", e);
  process.exit(1);
});
