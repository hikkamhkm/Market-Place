import express from 'express';
import { fileURLToPath } from 'node:url';
import type { Knex } from 'knex';
import { handleError, HttpError, requestContext } from './http.js';
import { identityRoutes, requireSession } from './identity/identity.js';
import { catalogRoutes } from './catalog/catalog.js';
import { orderRoutes } from './orders/routes.js';
import { adminControlRoutes } from './admin/controls.js';

export function createApp(db: Knex, options: {
  secureCookies?: boolean;
  browserOrigin?: string;
  trustProxyHops?: number;
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (options.trustProxyHops) app.set('trust proxy', options.trustProxyHops);
  app.use(requestContext);
  app.use(express.json({ limit: '32kb' }));

  app.get('/health/live', (_req, res) => { res.json({ status: 'ok' }); });
  app.get('/health/ready', async (_req, res) => {
    try {
      await db.raw('SELECT 1').timeout(2000);
      res.json({ status: 'ready' });
    } catch {
      throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable.');
    }
  });

  app.use('/api/v1/auth', identityRoutes(db, options));
  const signedIn = requireSession(db, options);
  app.use('/api/v1', catalogRoutes(db, signedIn));
  app.use('/api/v1', orderRoutes(db, signedIn));
  app.use('/api/v1', adminControlRoutes(db, signedIn));
  app.use('/admin', express.static(fileURLToPath(new URL('../../../apps/admin-dashboard/dist', import.meta.url))));
  app.use('/shop', express.static(fileURLToPath(new URL('../../../apps/shop-dashboard/dist', import.meta.url))));
  app.use(() => { throw new HttpError(404, 'NOT_FOUND', 'Resource not found.'); });
  app.use(handleError);
  return app;
}
