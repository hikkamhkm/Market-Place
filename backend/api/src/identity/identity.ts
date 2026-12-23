import { auditContext, authorizeAdmin, scopeOf, notify } from '../admin/access.js';
import { acceptInvite } from '../vendors/routes.js';
import { latest, snapshot, submission } from '../vendors/applications.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { Knex } from 'knex';
import type { Role } from '@grocery/shared';
import { z } from 'zod';
import { HttpError } from '../http.js';
import { hashPassword, verifyPassword } from './password.js';

export interface Actor {
  id: string;
  email: string;
  name: string;
  role: Role;
}

interface UserRow extends Actor {
  vendor_status_reason?: string | null;
  password_hash: string;
  active: number | boolean;
  vendor_status?: 'pending' | 'approved' | 'rejected' | 'suspended' | null;
}

interface SessionOptions {
  secureCookies?: boolean;
  browserOrigin?: string;
}

const sessionLifetime = 12 * 60 * 60 * 1000;
const sessionCookie = 'grocery_session';
const tokenFormat = /^[a-zA-Z0-9_-]{43}$/;
const email = z.string().trim().max(254).pipe(z.email()).transform((value) => value.toLowerCase());
const name = z.string().trim().min(1).max(100);
const newPassword = z.string().min(12).max(128);
const createUserInput = z.strictObject({ email, name, password: newPassword });
const loginInput = z.strictObject({
  email,
  password: z.string().min(1).max(128),
  client: z.enum(['web', 'mobile']),
});

function sessionHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function getToken(req: Request) {
  const authorization = req.get('authorization');
  if (authorization) {
    return { token: /^Bearer (.+)$/i.exec(authorization)?.[1], cookie: false };
  }

  const cookie = req.get('cookie')?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookie}=`));
  return { token: cookie?.slice(sessionCookie.length + 1), cookie: true };
}

function enforceBrowserOrigin(req: Request, options: SessionOptions) {
  const origin = options.browserOrigin ?? `${req.protocol}://${req.get('host')}`;
  if (req.get('origin') !== origin) {
    throw new HttpError(403, 'INVALID_ORIGIN', 'The browser request origin is not allowed.');
  }
}

export function requireSession(db: Knex, options: SessionOptions = {}): RequestHandler {
  return async (req, res, next) => {
    const { token, cookie } = getToken(req);
    if (!token || !tokenFormat.test(token)) {
      throw new HttpError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
    }
    if (cookie && req.method !== 'GET' && req.method !== 'HEAD') enforceBrowserOrigin(req, options);

    const actor = await db('sessions').join('users', 'sessions.user_id', 'users.id')
      .select('users.id', 'users.email', 'users.name', 'users.role')
      .where('sessions.token_hash', sessionHash(token))
      .where('sessions.expires_at', '>', new Date())
      .where('users.active', true).first<Actor>();
    if (!actor) throw new HttpError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
    res.locals.actor = actor;
    res.locals.sessionHash = sessionHash(token);
    if (actor.role === 'admin') {
      const scope = await scopeOf(db, actor.id);
      await authorizeAdmin(db, actor.id, scope, req.route.path, req.method, res.locals.requestId);
      Object.assign(actor, { scope });
      return auditContext.run({ scope, requestId: res.locals.requestId }, next);
    }
    next();
  };
}

export function currentActor(res: Response): Actor {
  return res.locals.actor as Actor;
}

export function requireRole(actor: Actor, ...roles: Role[]) {
  if (!roles.includes(actor.role)) {
    throw new HttpError(403, 'FORBIDDEN', 'You cannot perform this operation.');
  }
}

export async function createUser(db: Knex, input: unknown, role: Role, active = true): Promise<Actor> {
  const parsed = createUserInput.parse(input);
  const actor = { id: randomUUID(), email: parsed.email, name: parsed.name, role };
  try {
    await db('users').insert({ ...actor, active, password_hash: await hashPassword(parsed.password) });
  } catch (error) {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new HttpError(409, 'ACCOUNT_EXISTS', 'An account already uses that email.');
    }
    throw error;
  }
  return actor;
}

export async function resetPassword(db: Knex, input: unknown): Promise<void> {
  const parsed = createUserInput.pick({ email: true, password: true }).parse(input);
  const passwordHash = await hashPassword(parsed.password);
  await db.transaction(async (tx) => {
    const user = await tx<UserRow>('users').where({ email: parsed.email, active: true }).forUpdate().first('id');
    if (!user) throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'No active account uses that email.');
    await tx<UserRow>('users').where({ id: user.id }).update({ password_hash: passwordHash });
    await tx('sessions').where({ user_id: user.id }).delete();
  });
}

function throttle(attemptLimit: number): RequestHandler {
  const windowMs = 15 * 60 * 1000;
  const attempts = new Map<string, { count: number; expires: number }>();
  let nextPrune = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (now >= nextPrune) {
      for (const [id, attempt] of attempts) if (attempt.expires <= now) attempts.delete(id);
      nextPrune = now + 60_000;
    }

    const id = req.ip ?? 'unknown';
    let attempt = attempts.get(id);
    if (!attempt || attempt.expires <= now) {
      if (attempts.size >= 10_000) throw new HttpError(429, 'RATE_LIMIT', 'Try again later.');
      attempt = { count: 0, expires: now + windowMs };
      attempts.set(id, attempt);
    }
    if (attempt.count >= attemptLimit) {
      res.setHeader('Retry-After', String(Math.ceil((attempt.expires - now) / 1000)));
      throw new HttpError(429, 'RATE_LIMIT', 'Too many attempts. Try again later.');
    }
    attempt.count += 1;
    next();
  };
}

export function identityRoutes(db: Knex, options: SessionOptions) {
  const router = Router();
  const signedIn = requireSession(db, options);
  const cookie = { httpOnly: true, sameSite: 'strict' as const, secure: options.secureCookies ?? false, path: '/api/v1' };

  router.post('/register', throttle(10), async (req, res) => {
    const user = await createUser(db, req.body, 'customer');
    res.status(201).json({ user });
  });

  router.post('/accept-staff', throttle(10), async (req,res)=>{
    enforceBrowserOrigin(req,options);
    const {token,...data} = createUserInput.extend({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).parse(req.body);
    await db.transaction(async tx=>{
      const existing = await tx<UserRow>('users').where({email:data.email}).first();
      if (existing && (existing.role!=='shop' || !existing.active || !await verifyPassword(data.password,existing.password_hash))) {
        throw new HttpError(403,'ACCOUNT_UNAVAILABLE','Use the invited shop account and its password.');
      }
      const user = existing ?? await createUser(tx,data,'shop');
      await acceptInvite(tx,token,data.email,user.id);
    });
    res.sendStatus(204);
  });

  router.post('/resubmit-shop',throttle(10),async(req,res)=>{
    enforceBrowserOrigin(req,options);
    const data = z.strictObject({email,password:z.string().max(128),...submission}).parse(req.body);
    const user = await db<UserRow>('users').where({email:data.email,role:'shop'}).first();
    if (!user || !await verifyPassword(data.password,user.password_hash)) {
      throw new HttpError(403,'ACCOUNT_UNAVAILABLE','Check your application credentials.');
    }
    await db.transaction(async tx=>{
      const user_id = user.id;
      const application = await tx('shop_applications').where({user_id}).forUpdate().first();
      const version = await latest(tx,user_id);
      const reopened = await tx('approval_decisions').where({user_id,version,decision:'reopened'}).first();
      if (application?.status!=='rejected' || !reopened) throw new HttpError(409,'NOT_REOPENED','Wait for the admin to reopen this application.');
      await snapshot(tx,user_id,version+1,data);
      await tx('shop_applications').where({user_id}).update({status:'pending',shop_name:data.shopName,
        pickup_address:data.pickupAddress,submitted_at:new Date(),reviewed_at:null,reviewed_by:null});
      await tx('users').where({id:user_id}).update({vendor_status:'pending',vendor_status_reason:null});
      await notify(tx,user_id,'Revised application received.');
    });
    res.sendStatus(204);
  });

  router.post('/shop-applications', throttle(10), async (req, res) => {
    enforceBrowserOrigin(req, options);
    const { shopName, pickupAddress, documents, ...details } = createUserInput.extend(submission).parse(req.body);
    await db.transaction(async (tx) => {
      const owner = await createUser(tx, details, 'shop', false);
      await notify(tx, owner.id, 'Shop application received.');
      await tx('shop_applications').insert({ user_id: owner.id, shop_name: shopName, pickup_address: pickupAddress });
      await snapshot(tx,owner.id,1,{shopName,pickupAddress,documents});
      await tx('users').where({ id: owner.id }).update({ vendor_status: 'pending' });
    });
    res.status(201).json({ status: 'pending' });
  });

  router.post('/login', throttle(25), async (req, res) => {
    const input = loginInput.parse(req.body);
    if (input.client === 'web') enforceBrowserOrigin(req, options);

    const record = await db<UserRow>('users').where({ email: input.email }).first();
    if (!(await verifyPassword(input.password, record?.password_hash)) || !record) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }
    if (record.role === 'shop' && record.vendor_status === 'suspended') {
      throw new HttpError(403, 'SHOP_SUSPENDED', record.vendor_status_reason || 'Your vendor account is suspended. Contact the marketplace administrator.');
    }
    if (!record.active) {
      const application = record.role === 'shop'
        ? await db('shop_applications').where({ user_id: record.id }).first('status')
        : undefined;
      if (application?.status === 'pending') {
        throw new HttpError(403, 'SHOP_PENDING', 'Your shop application is awaiting admin approval.');
      }
      if (application?.status === 'rejected') {
        throw new HttpError(403, 'SHOP_REJECTED', record.vendor_status_reason || 'Your shop application was declined. Contact the marketplace administrator.');
      }
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }

    const user = { id: record.id, name: record.name, email: record.email, role: record.role };
    if (user.role === 'admin') Object.assign(user, { scope: await scopeOf(db, user.id) });
    const token = randomBytes(32).toString('base64url');
    await db.transaction(async (tx) => {
      // Serialize session creation with password resets after password verification.
      const current = await tx<UserRow>('users').where({ id: user.id }).forUpdate().first('password_hash', 'active');
      if (!current?.active || current.password_hash !== record.password_hash) {
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
      }
      await tx('sessions').where({ user_id: user.id }).andWhere('expires_at', '<=', new Date()).delete();
      await tx('sessions').insert({ token_hash: sessionHash(token), user_id: user.id, expires_at: new Date(Date.now() + sessionLifetime) });
    });

    if (input.client === 'mobile') {
      res.json({ user, token });
    } else {
      res.cookie(sessionCookie, token, { ...cookie, maxAge: sessionLifetime });
      res.json({ user });
    }
  });

  router.get('/me', signedIn, (_req, res) => { res.json({ user: currentActor(res) }); });
  router.post('/logout', signedIn, async (_req, res) => {
    await db('sessions').where({ token_hash: res.locals.sessionHash }).delete();
    res.clearCookie(sessionCookie, cookie).status(204).end();
  });

  return router;
}
