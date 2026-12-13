/**
 * Cloudflare Workers entry for user.mealdirectly.com.
 *
 * Static files from dist/ (and the SPA fallback to index.html) are served by
 * Workers Static Assets for free, with no CPU billed. Only /api/* and /healthz
 * reach this code, where the same Express app as on Vercel handles them through
 * Cloudflare's Node HTTP server support.
 */
import { createServer } from 'node:http';
import { httpServerHandler } from 'cloudflare:node';
import { createApp } from './server.js';

const PORT = 8787;

// Workers forbid timers and random values at startup, and express-rate-limit
// starts a timer when the app is built, so build the app on the first request.
let app: ReturnType<typeof createApp> | undefined;
createServer((req, res) => {
  app ??= createApp({ isProd: true });
  app(req, res);
}).listen(PORT);

export default httpServerHandler({ port: PORT });
