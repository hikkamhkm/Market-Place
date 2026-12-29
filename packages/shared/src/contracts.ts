import type { OrderStatus, Role } from './index.js';

export interface User {
  scope?: 'platform'|'delivery'|'catalog'|'vendor'|'audit';
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface Page<T> {
  items: T[];
  page: number;
  hasMore: boolean;
}

export interface Location {
  id: string;
  name: string;
  kind: 'shop' | 'warehouse';
}

export interface Store extends Location {
  radiusKm?: number;
  featured?: string[];
  featuredCategories?: string;
  cardStyle?: 'classic'|'compact'|'wide';
  theme: string;
  slogan: string;
  logoUrl?: string;
  bannerUrl?: string;
  open: boolean;
  latitude?: number;
  longitude?: number;
  areaIds: string[];
  aliases: string;
  rating?: number;
  reviewCount?: number;
}

export interface StaffLocation extends Location {
  pickupAddress: string;
  active: boolean;
}

export interface Product {
  imageUrl?: string;
  imageUrls?: string[];
  description?: string;
  category?: string;
  aliases?: string;
  id: string;
  name: string;
  unit: string;
  priceMinor: number;
  available: number;
}

export interface StockItem extends Product {
  onHand: number;
  reserved: number;
  active: boolean;
}

export interface Area {
  id: string;
  name: string;
  active: boolean;
  feeMinor: number;
}

export interface Rider {
  id: string;
  name: string;
}

export interface OrderLine {
  productId: string;
  name: string;
  unit: string;
  quantity: number;
  priceMinor: number;
}

export interface Quote {
  originalMinor?: number;
  originalFeeMinor?: number;
  discountMinor?: number;
  code?: string;
  locationId: string;
  areaId: string;
  items: OrderLine[];
  subtotalMinor: number;
  feeMinor: number;
  totalMinor: number;
  currency: 'LKR';
  quoteVersion: string;
}

export interface OrderSummary {
  id: string;
  status: OrderStatus;
  cashStatus: 'due' | 'collected' | 'void';
  currency: 'LKR';
  location: Location;
  deliveryArea: string;
  subtotalMinor: number;
  feeMinor: number;
  totalMinor: number;
  createdAt: string;
  updatedAt: string;
  rider?: Rider | null;
}

export interface Order extends OrderSummary {
  canCancel?: boolean;
  settlement?: {collectedMinor:number;creditMinor:number;resolution:string;replacementId?:string};
  deliveryAttempts?: {
    at:string; attemptNumber:number; outcome:string; recipientName?:string; notes?:string;
    failureReason?:string; photoUrl?:string; signatureUrl?:string; attachments?:string[];
    latitude?:string; longitude?:string;
    items:{productId:string; delivered:number; returned:number}[];
  }[];
  items: OrderLine[];
  history: { action: string; status: OrderStatus; at: string }[];
  pickupAddress?: string;
  deliveryAddress?: string;
  contactPhone?: string;
}

export const statusLabels: Record<OrderStatus, string> = {
  placed: 'Placed',
  packing: 'Packing',
  ready: 'Ready for pickup',
  picked_up: 'Picked up',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  delivery_failed: 'Delivery attempt failed',
  returned: 'Returned',
};
