import type { Order, Page, Product, Store } from '@grocery/shared';
import { publicApi } from '@grocery/mobile-ui';
import { Platform } from 'react-native';
import * as GPS from 'expo-location';

export interface Offer {
  bannerUrl?: string;
  id: string; locationId: string; productId: string; title: string; endsAt: string;
  priceMinor: number; originalMinor: number; code?: string; description: string;
}
export interface Point { latitude: number; longitude: number }
export interface CartLine { product: Product; quantity: number }

const base = process.env.EXPO_PUBLIC_API_URL
  ?? (Platform.OS === 'web' ? '' : Platform.OS === 'android' ? 'http://10.0.2.2:3000' : 'http://127.0.0.1:3000');
export const media = (url: string) => url.startsWith('/') ? base.replace(/\/$/, '') + url : url;
export const covers = (shop: Store, id: string) => !shop.areaIds.length || shop.areaIds.includes(id);

export async function currentPin(): Promise<Point> {
  if (!(await GPS.requestForegroundPermissionsAsync()).granted) {
    throw new Error('Location access is off. Select your delivery area manually or allow location in settings.');
  }
  const { coords: { latitude, longitude } } = await GPS.getCurrentPositionAsync({ accuracy: GPS.Accuracy.High });
  return { latitude, longitude };
}

export function distanceKm(pin: Point, shop: Store) {
  if (shop.latitude == null || shop.longitude == null) return undefined;
  const rad = Math.PI / 180;
  const a = Math.sin((shop.latitude - pin.latitude) * rad / 2) ** 2
    + Math.cos(shop.latitude * rad) * Math.cos(pin.latitude * rad)
    * Math.sin((shop.longitude - pin.longitude) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
}

const terms = [
  'rice அரிசி සහල් හාල් arisi arissi haal sahal', 'milk பால் කිරි paal pal kiri',
  'lentils dhal dal பருப்பு පරිප්පු paruppu parippu', 'coconut தேங்காய் පොල් thengai pol',
  'tomatoes tomato தக்காளி තක්කාලි thakkali takkali', 'tea தேயிலை தேநீர் තේ theyilai theneer',
  'sugar சீனி சர்க்கரை සීනි seeni sakkarai', 'eggs egg முட்டை බිත්තර muttai biththara',
  'flour மாவு පිටි maavu piti', 'chillies chili chilli மிளகாய் මிளகாய்‍ මිරිස් milagai miris',
  'salt உப்பு ලුණු uppu lunu', 'bread பாண் පාන් paan', 'onion onions வெங்காயம் ලූනු vengayam',
  'potato potatoes உருளைக்கிழங்கு අල urulaikilangu ala', 'oil எண்ணெய் තෙල් ennai thel',
  'fish மீன் මාළු meen malu', 'chicken கோழி කුකුළු kozhi kukul', 'apple apples ஆப்பிள் ඇපල්',
  'banana bananas வாழை வாழைப்பழம் කෙසෙල් vazhai kesel', 'green பச்சை කොළ pachai',
  'red சிவப்பு රතු sivappu rathu', 'shop store கடை කඩය kadai kadaya',
].map(line => line.split(' '));

function normal(text: string) {
  return text.normalize('NFKC').toLowerCase().trim().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
}

// Allow one typo or a swapped pair in longer words without fuzzy matching short units.
function closeWord(a: string, b: string) {
  if (a.length < 4 || Math.abs(a.length - b.length) > 1 || /\d/.test(a + b)) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i + Number(a.length > b.length)) === b.slice(i + Number(a.length < b.length));
  return a.slice(i + 1) === b.slice(i + 1)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

export function matcher(query: string) {
  const groups = normal(query).split(' ').map(word => terms.find(group => group.includes(word))
    ?? terms.find(group => group.some(alias => closeWord(word, alias))) ?? [word]);
  return (...fields: (string | undefined)[]) => {
    const value = normal(fields.join(' '));
    const words = value.split(' ');
    return groups.every(group => group.some(word => value.includes(word) || words.some(token => closeWord(word, token))));
  };
}

export function sameProduct(a: Product, b: Product) {
  return a.id === b.id || (normal(a.name) === normal(b.name)
    && a.unit.toLowerCase().replace(/\s/g, '') === b.unit.toLowerCase().replace(/\s/g, ''));
}

export function productPage(id: string, page: number, query = '') {
  return publicApi<Page<Product>>('/locations/' + id + '/products?limit=50&page=' + page
    + '&q=' + encodeURIComponent(query.slice(0, 100)));
}

// Stop once all requested product IDs have been found, including items beyond the first page.
export async function findItems(locationId: string, ids: string[]) {
  const found = new Map<string, Product>();
  for (let page = 1; ; page++) {
    const data = await productPage(locationId, page);
    for (const product of data.items) if (ids.includes(product.id)) found.set(product.id, product);
    if (!data.hasMore || found.size === ids.length) return found;
  }
}

export function mergeOrder(order: Order, current: CartLine[], found: Map<string, Product>) {
  const lines = [...current];
  const warnings: string[] = [];
  for (const item of order.items) {
    const product = found.get(item.productId);
    const index = lines.findIndex(line => line.product.id === item.productId);
    if (!product?.available || (index < 0 && lines.length >= 20)) {
      warnings.push(item.name + (product?.available ? ' — basket full' : ' — unavailable'));
      continue;
    }
    const wanted = item.quantity + (lines[index]?.quantity ?? 0);
    const quantity = Math.min(99, product.available, wanted);
    if (quantity !== wanted) warnings.push(product.name + ' — limited to ' + quantity);
    if (product.priceMinor !== item.priceMinor) warnings.push(product.name + ' — price changed');
    lines[index < 0 ? lines.length : index] = { product, quantity };
  }
  return { lines, warnings };
}
