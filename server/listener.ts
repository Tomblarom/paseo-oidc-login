import { createServer, type RequestListener, type Server } from "node:http";

const RETRY_MS = 3000;

/** The HTTP listener, moved whenever the settings change. A port that is taken is tried again. */
export function createListener(handle: RequestListener, log: (message: string) => void) {
  let server: Server | undefined;
  let wanted: { host: string; port: number } | undefined;
  let failure: string | null = null;
  let retry: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();

  const close = async () => {
    clearTimeout(retry);
    const current = server;
    server = undefined;
    if (!current) return;
    await new Promise<void>((resolve) => {
      current.close(() => resolve());
      current.closeAllConnections();
    });
  };

  const open = async () => {
    await close();
    if (!wanted) return;
    const { host, port } = wanted;
    const next = createServer({ maxHeaderSize: 16 * 1024 }, handle);
    next.headersTimeout = 10_000;
    next.requestTimeout = 30_000;
    next.keepAliveTimeout = 5_000;
    next.maxHeadersCount = 60;
    next.maxConnections = 256;
    try {
      await new Promise<void>((resolve, reject) => {
        next.once("error", reject);
        next.listen(port, host, () => resolve());
      });
      next.removeAllListeners("error");
      next.on("error", (error) => log(`Listener error: ${error.name}`));
      server = next;
      failure = null;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "error";
      if (failure !== code) log(`Cannot listen for sign-ins: ${code}`);
      failure = code;
      retry = setTimeout(() => void run(open), RETRY_MS);
      retry.unref();
    }
  };

  const run = (step: () => Promise<void>) => {
    queue = queue.then(step).catch((error) => log(`Listener error: ${(error as Error).name}`));
    return queue;
  };

  return {
    listen(host: string, port: number) {
      if (wanted?.host === host && wanted.port === port) return queue;
      wanted = { host, port };
      return run(open);
    },
    close() {
      wanted = undefined;
      return run(close);
    },
    /** Why nothing is listening, if so. */
    get failure() {
      return failure;
    },
    get listening() {
      return server?.listening === true;
    },
  };
}
