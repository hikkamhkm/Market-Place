import { createHash } from 'node:crypto';
import type { OrderAction, OrderStatus } from '@grocery/shared';
import { z } from 'zod';
import { uuid } from '../catalog/catalog.js';

export type CashStatus = 'due' | 'collected' | 'void';

export interface OrderRow {
  id: string;
  customer_id: string;
  location_id: string;
  delivery_area_id: string;
  delivery_area_name: string;
  pickup_address: string;
  delivery_address: string;
  contact_phone: string;
  subtotal_minor: number | string;
  fee_minor: number;
  total_minor: number | string;
  status: OrderStatus;
  cash_status: CashStatus;
  checkout_key: string;
  request_hash: string;
  created_at?: Date;
  updated_at?: Date;
}

export interface ItemRow {
  order_id: string;
  location_id: string;
  product_id: string;
  name: string;
  unit: string;
  quantity: number;
  price_minor: number;
}

export interface AssignmentRow {
  order_id: string;
  rider_id: string;
  assigned_by: string;
  assigned_at: Date;
}

export interface EventRow {
  order_id: string;
  actor_id: string;
  action: string;
  status: OrderStatus;
  action_key: string | null;
  request_hash: string | null;
  related_user_id?: string;
  restocked?: boolean;
  created_at: Date;
}
export interface DeliveryAttemptRow { id: string; order_id: string; rider_id: string; attempt_number: number; outcome: 'delivered' | 'failed'; recipient_name: string | null; notes: string | null; failure_reason: string | null; photo_url: string | null; signature_url: string | null; latitude: number | null; longitude: number | null; created_at: Date; }

const cartItems = z.array(z.strictObject({ productId: uuid, quantity: z.number().int().min(1).max(99) }))
  .min(1).max(20)
  .refine((items) => new Set(items.map(({ productId }) => productId)).size === items.length)
  .transform((items) => items.sort((a, b) => a.productId.localeCompare(b.productId)));
const cartInput = z.strictObject({
  locationId: uuid, areaId: uuid, items: cartItems,
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,32}$/).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});
export const quoteInput = cartInput.refine(
  pin => (pin.latitude === undefined) === (pin.longitude === undefined),
  'Provide both coordinates of the delivery pin.',
);
export const checkoutInput = quoteInput.safeExtend({
  quoteVersion: z.string().regex(/^[a-f0-9]{64}$/),
  deliveryAddress: z.string().trim().min(5).max(300),
  contactPhone: z.string().trim().regex(/^\+?[\d][\d ()-]{7,23}$/),
});
export const idempotencyKey = z.string().regex(/^[a-zA-Z0-9._:-]{8,100}$/);
export type QuoteInput = z.infer<typeof quoteInput>;
export type CheckoutInput = z.infer<typeof checkoutInput>;

export const transitions = {
  'start-packing': { from: ['placed'], to: 'packing' },
  'mark-ready': { from: ['packing'], to: 'ready' },
  pickup: { from: ['ready'], to: 'out_for_delivery' },
  deliver: { from: ['picked_up', 'out_for_delivery'], to: 'delivered' },
  'fail-delivery': { from: ['picked_up', 'out_for_delivery'], to: 'delivery_failed' },
  'retry-delivery': { from: ['delivery_failed'], to: 'out_for_delivery' },
  'confirm-return': { from: ['delivery_failed'], to: 'returned' },
  cancel: { from: ['placed', 'packing', 'ready'], to: 'cancelled' },
} satisfies Record<OrderAction, { from: OrderStatus[]; to: OrderStatus }>;

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
