import { useEffect, useState } from 'react';
import { Image, View } from 'react-native';
import { Button, Card, Feedback, Label, publicApi, Row, TextLine, useRemote, type useSession } from '@grocery/mobile-ui';
import { formatLkr, type Area, type Page, type Product, type Quote, type Store } from '@grocery/shared';
import { covers, findItems, matcher, media, productPage, sameProduct } from './shopping';
import { ProductPhoto } from './MarketPhotography';

export function useCatalog(store: Store, target: string, query: string, featured: boolean) {
  const [page, setPage] = useState(1);
  const [revision, reload] = useState(0);
  const [data, setData] = useState<Page<Product>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setData(undefined);
    setError('');
    async function load() {
      const ids = target ? [target] : featured ? store.featured : undefined;
      if (ids?.length) {
        const found = await findItems(store.id, ids);
        return { items: [...found.values()], page: 1, hasMore: false };
      }
      if (!query.trim()) return productPage(store.id, page);
      const matches = matcher(query);
      let next = page;
      while (current) {
        const result = await productPage(store.id, next);
        const items = result.items.filter(p => matches(p.name, p.unit, p.aliases, p.category, p.description));
        if (items.length || !result.hasMore || next >= page + 4) return { ...result, items };
        next++;
      }
    }
    const timer = setTimeout(() => {
      void load().then(result => { if (current) setData(result); },
        (e: Error) => { if (current) setError(e.message); });
    }, query ? 260 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [store, target, featured, query, page, revision]);
  return { data, pending: !data && !error, error, page, setPage, refresh: () => reload(n => n + 1) };
}

export function ProductImages({ product }: { product: Product }) {
  const [index, select] = useState(0);
  const photos = [...new Set([product.imageUrl, ...product.imageUrls ?? []].filter((url): url is string => !!url))];
  const url = photos[index] ?? photos[0];
  if (!url) return <ProductPhoto name={product.name} />;
  return <View>
    <Image style={{ width: '100%', aspectRatio: 1.45 }} resizeMode="contain"
      source={{ uri: media(url) }} accessibilityLabel={product.name} />
    {photos.length > 1 && <Button label={'Photo ' + (index + 1) + ' of ' + photos.length} secondary
      onPress={() => select((index + 1) % photos.length)} />}
  </View>;
}

type Session = ReturnType<typeof useSession>;
interface Match { store: Store; item: Product; quote?: Quote }
export function Compare({ product, stores, choose, auth }: {
  product: Product; stores: Store[]; choose: (store: Store, id: string) => void; auth: Session;
}) {
  const areas = useRemote<Page<Area>>(publicApi, '/delivery-areas?limit=50');
  const [areaId, select] = useState('');
  const [matches, setMatches] = useState<Match[]>([]);
  const [pending, setPending] = useState(true);
  const [partial, setPartial] = useState(false);
  const [limit, setLimit] = useState(10);
  useEffect(() => {
    let current = true;
    setPending(true);
    setPartial(false);
    setMatches([]);
    async function compare() {
      const results: Match[] = [];
      const eligible = stores.filter(s => s.open && (!areaId || covers(s, areaId)));
      for (const store of eligible.slice(0, limit)) {
        if (!current) return;
        try {
          const result = await productPage(store.id, 1, product.name);
          const item = result.items.find(p => p.available > 0 && sameProduct(product, p));
          if (!item) continue;
          const match: Match = { store, item };
          results.push(match);
          if (auth.session && areaId && !store.radiusKm && current) {
            const response = await auth.api<{quote: Quote}>('/checkout/quote', { method: 'POST',
              body: { locationId: store.id, areaId, items: [{ productId: item.id, quantity: 1 }] } });
            match.quote = response.quote;
          }
        } catch { if (current) setPartial(true); }
      }
      if (current) {
        setMatches(results.sort((a, b) => (a.quote?.totalMinor ?? Infinity) - (b.quote?.totalMinor ?? Infinity)
          || a.item.priceMinor - b.item.priceMinor));
        setPending(false);
      }
    }
    void compare();
    return () => { current = false; };
  }, [auth.api, auth.session, areaId, product, stores, limit]);
  return <Card>
    <Label>Compare · {product.name} · {product.unit}</Label>
    <TextLine muted>Matching names and packs at open stores. {auth.session
      ? 'Select an area for a one-item total including delivery. Pin-based fees are confirmed at checkout.'
      : 'Log in for delivery totals.'}</TextLine>
    {auth.session && <Row>{areas.data?.items.map(a => <Button key={a.id} label={a.name} secondary
      selected={areaId === a.id} onPress={() => select(a.id)} />)}</Row>}
    <Feedback error={areas.error} pending={pending} />
    {partial && <TextLine muted>Some prices or fees were unavailable.</TextLine>}
    {!pending && !matches.length && <TextLine>No matching products in stock at the shops checked.</TextLine>}
    {matches.map(({ store, item, quote }) => <View key={store.id}>
      <Row><Button label={store.name} secondary onPress={() => choose(store, item.id)} />
        <TextLine>{formatLkr(quote?.subtotalMinor ?? item.priceMinor)}</TextLine></Row>
      {quote && <TextLine>Delivery {formatLkr(quote.feeMinor)} · Total {formatLkr(quote.totalMinor)}</TextLine>}
    </View>)}
    {limit < stores.length && <Button label="Compare more shops" disabled={pending} secondary onPress={() => setLimit(n => n + 10)} />}
  </Card>;
}
