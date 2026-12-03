import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export const requestContext: RequestHandler = (req, res, next) => {
  const requestId = randomUUID();
  const started = performance.now();
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.on('finish', () => {
    if (process.env.NODE_ENV === 'test') return;
    console.info(JSON.stringify({
      event: 'http_request', requestId, method: req.method,
      status: res.statusCode, durationMs: Math.round(performance.now() - started),
    }));
  });
  next();
};

export const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const requestId = res.locals.requestId;
  let result = new HttpError(500, 'INTERNAL_ERROR', 'The server could not complete the request.');
  if (error instanceof HttpError) result = error;
  else if (error instanceof ZodError) {
    const issue = error.issues[0];
    const path = issue?.path.join('.');
    result = new HttpError(400, 'INVALID_INPUT', path ? `Invalid value for ${path}.` : 'Invalid input.');
  } else if (error?.type === 'entity.parse.failed') {
    result = new HttpError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
  } else if (error?.type === 'entity.too.large') {
    result = new HttpError(413, 'BODY_TOO_LARGE', 'The request body is too large.');
  } else if (error?.code === 'ER_LOCK_WAIT_TIMEOUT' || error?.code === 'ER_LOCK_DEADLOCK') {
    result = new HttpError(503, 'RETRY_LATER', 'The database is busy. Retry the request.');
  } else {
    console.error(JSON.stringify({ event: 'request_failed', requestId, errorType: error?.name }));
  }
  res.status(result.status).json({ error: { code: result.code, message: result.message, requestId } });
};
