import { vendorRoutes } from './vendors/routes.js';
import { storefrontRoutes } from './catalog/storefront.js';
import { photoRoutes } from './catalog/photos.js';
import { offerRoutes } from './catalog/offers.js';
import { communityRoutes } from './vendors/community.js';
import { trackingRoutes } from './orders/tracking.js';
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
  const signedIn = requireSession(db, options);
  for(const path of ['/api/v1/branding/:id','/api/v1/shop/offers'])
    app.post(path, signedIn, express.json({limit:'6mb',inflate:false}));
  app.use(express.json({ limit: '32kb' }));
  if (process.env.SERVE_MOBILE_WEB === 'true') {
    app.get('/', (_req, res) => res.type('html').send(`<!doctype html><title>Hikkam Marketplace</title>
      <main style="font:22px system-ui;margin:12% auto;max-width:540px"><h1>Hikkam Marketplace</h1>
      <p><a href="http://localhost:8081/">Customer shop</a></p><p><a href="/shop/">Vendor dashboard</a></p>
      <p><a href="/admin/">Admin dashboard</a></p><p><a href="http://localhost:8082/">Rider deliveries</a></p></main>`));
  }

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
  app.use('/api/v1', storefrontRoutes(db,signedIn));
  app.use('/api/v1', photoRoutes(db,signedIn));
  app.use('/api/v1', offerRoutes(db,signedIn));
  app.use('/api/v1', communityRoutes(db,signedIn));
  app.use('/api/v1', trackingRoutes(db,signedIn));
  app.use('/api/v1', vendorRoutes(db, signedIn));
  app.use('/api/v1', catalogRoutes(db, signedIn));
  app.use('/api/v1', orderRoutes(db, signedIn));
  app.use('/api/v1', adminControlRoutes(db, signedIn));
  app.use('/admin', express.static(fileURLToPath(new URL('../../../apps/admin-dashboard/dist', import.meta.url))));
  app.use('/shop', express.static(fileURLToPath(new URL('../../../apps/shop-dashboard/dist', import.meta.url))));
  app.use(() => { throw new HttpError(404, 'NOT_FOUND', 'Resource not found.'); });
  app.use(handleError);
  return app;
}
