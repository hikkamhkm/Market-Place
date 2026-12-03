import type { ApiErrorBody } from './index.js';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId?: string) {
    super(message);
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH';
  body?: unknown;
  key?: string;
}

export function createApi({ base = '', token }: { base?: string; token?: string } = {}) {
  return async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${base.replace(/\/$/, '')}/api/v1${path}`, {
        method: options.method ?? 'GET',
        credentials: base ? 'omit' : 'same-origin',
        signal: controller.signal,
        headers: {
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(options.body !== undefined && { 'Content-Type': 'application/json' }),
          ...(options.key && { 'Idempotency-Key': options.key }),
        },
        ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
      });
      if (response.status === 204) return undefined as T;
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = (data as ApiErrorBody | null)?.error;
        throw new ApiError(response.status, detail?.code ?? 'REQUEST_FAILED', detail?.message ?? 'The request failed.', detail?.requestId);
      }
      if (data === null) throw new Error('The server returned an unreadable response.');
      return data as T;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (controller.signal.aborted) throw new Error('The request timed out. Check your connection and try again.', { cause: error });
      if (error instanceof TypeError) throw new Error('Could not connect. Check your connection and try again.', { cause: error });
      throw error;
    } finally {
      clearTimeout(deadline);
    }
  };
}

const money = new Intl.NumberFormat('en-LK', { currency: 'LKR', style: 'currency' });
export const formatLkr = (minor: number) => money.format(minor / 100);
