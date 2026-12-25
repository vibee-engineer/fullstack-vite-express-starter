// @vitest-environment node
/**
 * vite-proxy-host.test.ts — under `npm run dev` (no nginx), Vite's proxy must
 * hand Google sign-in requests to Express with the BROWSER's Host.
 *
 * The server builds redirect_uri from the request's host (MD-0011), and the
 * broker accepts it only on the app's own hosts. Vite's string-shorthand proxy
 * sets changeOrigin: true, which rewrites Host to the target (localhost:3001),
 * so the callback pointed at the API port and the broker refused it (400).
 *
 * This starts a real Vite dev server from vite.config.ts, points its proxy at a
 * stub that echoes the headers it receives, and asks through Vite.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';

let stub: http.Server;
let vite: ViteDevServer;
let viteHost: string;

/** GET through the Vite dev server; the stub answers with the headers it saw. */
function viaVite(pathname: string): Promise<Record<string, string | undefined>> {
  return new Promise((resolve, reject) => {
    http
      .get(
        {
          host: '127.0.0.1',
          port: Number(viteHost.split(':')[1]),
          path: pathname,
          headers: { host: viteHost },
        },
        (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(body));
            } catch (err) {
              reject(err);
            }
          });
        },
      )
      .on('error', reject);
  });
}

beforeAll(async () => {
  stub = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({ host: req.headers.host, forwardedHost: req.headers['x-forwarded-host'] }),
    );
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  const stubPort = (stub.address() as AddressInfo).port;

  // vite.config.ts reads VITE_API_PROXY when it loads: point both proxies at the stub.
  const previous = process.env.VITE_API_PROXY;
  process.env.VITE_API_PROXY = `http://127.0.0.1:${stubPort}`;
  try {
    vite = await createServer({
      configFile: path.resolve(import.meta.dirname, '../../vite.config.ts'),
      root: path.resolve(import.meta.dirname, '../..'),
      logLevel: 'silent',
      server: { port: 0, host: '127.0.0.1', strictPort: false, hmr: false },
      // No file watching: a test server needs none, and watchers are a limited machine
      // resource. Vite's config merge drops a null override, so set it once resolved.
      plugins: [
        {
          name: 'test-no-watch',
          configResolved(config) {
            (config.server as { watch: unknown }).watch = null;
          },
        },
      ],
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    await vite.listen();
  } finally {
    if (previous === undefined) delete process.env.VITE_API_PROXY;
    else process.env.VITE_API_PROXY = previous;
  }
  const port = (vite.httpServer!.address() as AddressInfo).port;
  // What a browser on `npm run dev` sends: the dev server's own address.
  viteHost = `localhost:${port}`;
});

afterAll(async () => {
  await vite?.close();
  await new Promise<void>((r) => stub?.close(() => r()));
});

describe('Vite dev proxy and the Google sign-in host', () => {
  it("/auth/google reaches Express with the browser's Host, so redirect_uri is built on it", async () => {
    const seen = await viaVite('/auth/google/start');
    expect(seen.host).toBe(viteHost);
  });

  it('/auth/google also sends X-Forwarded-Host as the browser saw it', async () => {
    const seen = await viaVite('/auth/google/callback?code=c&state=s');
    expect(seen.forwardedHost).toBe(viteHost);
  });

  it('control: /api (string shorthand, unchanged) does rewrite Host, so the test can tell the two apart', async () => {
    const seen = await viaVite('/api/health');
    expect(seen.host).not.toBe(viteHost);
  });
});
