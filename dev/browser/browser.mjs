// Shared browser setup for the dev runs.
import { createRequire } from "node:module";
import { env } from "../client.mjs";

const require = createRequire(`${env("CACHE_DIR")}/tools/package.json`);
const { chromium } = require("playwright-core");

/** A browser that cannot reach a daemon on the default port 6767. */
export async function openBrowser() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  });
  const blocked = [];
  async function profile(options = {}) {
    const context = await browser.newContext({
      viewport: { width: 1200, height: 800 },
      locale: "en-US",
      // The dev certificates come from a throwaway CA.
      ignoreHTTPSErrors: true,
      ...options,
    });
    // The web app probes localhost:6767 by itself when its own host refuses it. That is the
    // developer's real daemon, so no request and no WebSocket may get there.
    await context.routeWebSocket(/:6767(\/|$)/, (socket) => {
      blocked.push(socket.url());
      socket.close();
    });
    await context.route(/:6767(\/|$)/, (route) => route.abort());
    return context;
  }
  return { browser, context: await profile(), profile, blocked };
}
