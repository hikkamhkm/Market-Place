export const roles = ['customer', 'shop', 'rider', 'admin'] as const;
export type Role = (typeof roles)[number];

export const orderStatuses = [
  'placed', 'packing', 'ready', 'picked_up', 'out_for_delivery', 'delivered',
  'cancelled', 'delivery_failed', 'returned',
] as const;
export type OrderStatus = (typeof orderStatuses)[number];

export const orderActions = [
  'start-packing', 'mark-ready', 'pickup', 'deliver', 'fail-delivery',
  'retry-delivery', 'confirm-return', 'cancel',
] as const;
export type OrderAction = (typeof orderActions)[number];

export interface ApiErrorBody {
  error: { code: string; message: string; requestId?: string };
}

export * from './client.js';
export * from './contracts.js';
