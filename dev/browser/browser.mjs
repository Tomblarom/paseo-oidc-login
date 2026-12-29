// Shared browser setup for the experiments.
import { createRequire } from "node:module";
import { homedir } from "node:os";

const cache = process.env.CACHE_DIR ?? `${homedir()}/.cache/paseo-oidc-login`;
const require = createRequire(`${cache}/tools/package.json`);
const { chromium } = require("playwright-core");

/** A browser profile that cannot reach a daemon on the default port 6767. */
export async function openBrowser() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  });
  const context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    locale: "en-US",
  });
  // The web app probes localhost:6767 by itself when its own host refuses it. That is the
  // developer's real daemon, so no request and no WebSocket may get there.
  const blocked = [];
  await context.routeWebSocket(/:6767(\/|$)/, (socket) => {
    blocked.push(socket.url());
    socket.close();
  });
  await context.route(/:6767(\/|$)/, (route) => route.abort());
  return { browser, context, blocked };
}
