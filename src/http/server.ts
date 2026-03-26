/**
 * HTTP server lifecycle (S13.7).
 *
 * Binds to loopback 127.0.0.1 by default.
 * Routes:
 *   GET  /            → HTML dashboard
 *   GET  /api/v1/*    → JSON API
 *   POST /api/v1/*    → JSON API
 */

import { createServer, type Server } from 'node:http';
import { logger } from '../logger.js';
import { renderDashboard } from './dashboard.js';
import { handleApi, type ApiContext } from './api.js';

export interface HttpServerOptions {
  port: number;
  host?: string;
  ctx: ApiContext;
}

export class HttpServer {
  private server: Server | null = null;
  private actualPort: number | null = null;

  async start(opts: HttpServerOptions): Promise<number> {
    const host = opts.host ?? '127.0.0.1';

    this.server = createServer((req, res) => {
      const url = req.url ?? '/';
      const path = url.split('?')[0];

      try {
        if (path.startsWith('/api/')) {
          handleApi(req, res, opts.ctx);
          return;
        }

        if (path === '/' || path === '/index.html') {
          const html = renderDashboard(opts.ctx.getState());
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
          return;
        }

        // 404
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'not_found', message: `Not found: ${path}` } }));
      } catch (err) {
        logger.error('HTTP request error', { error: String(err) });
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'internal_error', message: 'Internal server error' } }));
        }
      }
    });

    return new Promise<number>((resolve, reject) => {
      this.server!.listen(opts.port, host, () => {
        const addr = this.server!.address();
        const port = typeof addr === 'object' && addr !== null ? addr.port : opts.port;
        this.actualPort = port;
        logger.info('HTTP server listening', { host, port });
        resolve(port);
      });
      this.server!.once('error', reject);
    });
  }

  stop(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (!this.server) {
        resolve();
        return;
      }
      this.server.close(() => {
        logger.info('HTTP server stopped');
        resolve();
      });
    });
  }

  getPort(): number | null {
    return this.actualPort;
  }
}
