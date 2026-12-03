import { z } from 'zod';

const configuration = z.object({
  NODE_ENV: z.enum(['production', 'test', 'development']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^mysql$/ }),
  APP_ORIGIN: z.url({ protocol: /^https?$/ }).optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(4).default(0),
});

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = configuration.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map(({ path }) => path.join('.')).join(', ');
    throw new Error(`Invalid configuration fields: ${fields}`);
  }

  const production = result.data.NODE_ENV === 'production';
  const origin = result.data.APP_ORIGIN && new URL(result.data.APP_ORIGIN);
  if (production && (!origin || origin.protocol !== 'https:')) {
    throw new Error('Production requires an HTTPS APP_ORIGIN.');
  }
  return {
    host: result.data.HOST,
    port: result.data.PORT,
    databaseUrl: result.data.DATABASE_URL,
    production,
    browserOrigin: origin ? origin.origin : undefined,
    trustProxyHops: result.data.TRUST_PROXY_HOPS,
  };
}
