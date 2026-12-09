import { useEffect, useState } from 'react';
import { AppState, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import {
  ApiError, formatLkr, statusLabels, type Area, type Location, type Order,
  type OrderSummary, type Page, type Product, type Quote,
} from '@grocery/shared';
import {
  Button, Card, Feedback, Field, Heading, idempotent, Label, OrderInfo, Pager, palette, publicApi,
  Row, Shell, SignIn, Status, TextLine, useAction, useRemote, useSession,
} from '@grocery/mobile-ui';
import { StaffLinks } from './StaffLinks';
import { MarketPhoto, ProductPhoto } from './MarketPhotography';

type CustomerSession = ReturnType<typeof useSession>;
type Tab = 'browse' | 'basket' | 'orders' | 'account';
type CartLine = { product: Product; quantity: number };
type CheckoutBody = {
  locationId: string;
  areaId?: string;
  items: { productId: string; quantity: number }[];
  quoteVersion: string;
  deliveryAddress: string;
  contactPhone: string;
};

export function App() {
  const { width } = useWindowDimensions();
  const wide = width >= 760;
  const auth = useSession('customer');
  const accountAction = useAction();
  const [tab, setTab] = useState<Tab>('browse');
  const [kind, setKind] = useState<Location['kind']>('warehouse');
  const [location, setLocation] = useState<Location>();
  const [locationPage, setLocationPage] = useState(1);
  const [browseRevision, setBrowseRevision] = useState(0);
  const [baskets, setBaskets] = useState<Record<string, CartLine[]>>({});
  const [newOrder, setNewOrder] = useState('');
  const locations = useRemote<Page<Location>>(publicApi, `/locations?kind=${kind}&page=${locationPage}`, browseRevision);
  const source = location ?? locations.data?.items[0];
  const cart = source ? baskets[source.id] ?? [] : [];
  const cartCount = cart.reduce((count, line) => count + line.quantity, 0);
  const showsLogin = tab === 'account' || tab === 'orders' || (tab === 'basket' && cart.length > 0);

  function chooseKind(value: Location['kind']) {
    if (value === kind) return;
    setKind(value);
    setLocation(undefined);
    setLocationPage(1);
  }

  function updateBasket(product: Product, quantity: number) {
    if (!source) return;
    setLocation(source);
    setBaskets((values) => {
      const previous = values[source.id] ?? [];
      const lines = previous.filter((line) => line.product.id !== product.id);
      return { ...values, [source.id]: quantity > 0 ? [...lines, { product, quantity }] : lines };
    });
  }

  const authentication = auth.session === undefined && !auth.restoreError
    ? <Feedback pending />
    : <SignIn signIn={async (email, password) => {
      await auth.signIn(email, password);
      setTab((current) => current === 'account' ? 'browse' : current);
    }} loginLabel="Log in" register fullPage={tab === 'account'} restoreError={auth.restoreError}
      retryRestore={auth.retryRestore} useAnotherAccount={auth.useAnotherAccount} />;

  const navigation = <View style={styles.nav}>
    <Button label="Browse" secondary selected={tab === 'browse'} onPress={() => setTab('browse')} />
    <Button label={`Basket${cartCount ? ` (${cartCount})` : ''}`} secondary selected={tab === 'basket'} onPress={() => setTab('basket')} />
    <Button label="My orders" secondary selected={tab === 'orders'} onPress={() => setTab('orders')} />
  </View>;

  return <Shell maxWidth={1220} footer={!wide && navigation}>
    <View style={[styles.masthead, wide && styles.mastheadWide]}>
      <View style={styles.brand}>
        <View style={styles.brandMark}><Text style={styles.brandLetter}>G</Text></View>
        <View><Text style={styles.sourceLabel}>Eastern Fresh</Text><Text style={styles.brandName}>Grocery Marketplace</Text></View>
      </View>
      <Row>
        {wide && navigation}
        {auth.session ? <Button label="Log out" secondary disabled={accountAction.busy} onPress={() => {
          void accountAction.run(async () => {
            await auth.signOut();
            setNewOrder('');
          });
        }} /> : !showsLogin && <Button label="Log in" onPress={() => setTab('account')} />}
      </Row>
    </View>
    <Feedback error={accountAction.error} />
    <StaffLinks />
    {tab === 'account' && <View style={styles.authPanel}>{authentication}</View>}
    {tab === 'browse' && <>
      <View style={[styles.sourcePicker, wide && styles.sourcePickerWide]}>
        <Row>
          <Button label="Warehouse" secondary selected={kind === 'warehouse'} onPress={() => chooseKind('warehouse')} />
          <Button label="Partner shops" secondary selected={kind === 'shop'} onPress={() => chooseKind('shop')} />
        </Row>
        <Feedback {...locations} refresh={() => setBrowseRevision((value) => value + 1)} />
        {locations.data?.items.length === 0 && <TextLine muted>No active locations are available.</TextLine>}
        {!!locations.data?.items.length && <View style={styles.locationChoices}>
          {kind === 'shop' && <Text style={styles.sourceLabel}>Choose a shop</Text>}
          <Row>{locations.data.items.map((item) => <Button key={item.id} label={item.name} secondary
            selected={source?.id === item.id} onPress={() => setLocation(item)} />)}</Row>
          <Pager data={locations.data} page={locationPage} move={setLocationPage} />
        </View>}
      </View>
      {source && <Browse key={source.id} source={source} cart={cart} update={updateBasket} />}
    </>}
    {tab === 'basket' && <>
      <Heading title="Your basket" eyebrow={source?.name} />
      {!cart.length ? <Card><TextLine>Your basket is empty.</TextLine><Button label="Browse groceries" onPress={() => setTab('browse')} /></Card>
        : <View style={[styles.basketLayout, wide && styles.basketWide]}>
          <View style={styles.basketLines}><Card>
            <Label>Items in your basket</Label>
            {cart.map(({ product, quantity }) => <View key={product.id} style={styles.basketItem}>
            <Label>{product.name}</Label><TextLine muted>{product.unit} · {formatLkr(product.priceMinor * quantity)}</TextLine>
            <Row>
              <Button label="−" accessibilityLabel={`Remove one ${product.name}`} secondary onPress={() => updateBasket(product, quantity - 1)} />
              <TextLine>Quantity {quantity}</TextLine>
              <Button label="+" accessibilityLabel={`Add one ${product.name}`} secondary disabled={quantity >= Math.min(99, product.available)}
                onPress={() => updateBasket(product, quantity + 1)} />
            </Row>
            </View>)}
            <View style={styles.summaryLine}><Label>Items subtotal</Label><Label>{formatLkr(
              cart.reduce((total, { product, quantity }) => total + product.priceMinor * quantity, 0),
            )}</Label></View>
          </Card></View>
          <View style={[styles.checkoutPanel, wide && styles.checkoutWide]}>
          {auth.session && source ? <Checkout key={source.id} source={source} cart={cart} auth={auth} complete={(id) => {
            setBaskets((values) => ({ ...values, [source.id]: [] }));
            setNewOrder(id);
            setTab('orders');
          }} /> : authentication}
          </View>
        </View>}
    </>}
    {tab === 'orders' && (auth.session
      ? <Tracking auth={auth} initialId={newOrder} />
      : authentication)}
  </Shell>;
}

function Browse({ source, cart, update }: { source: Location; cart: CartLine[]; update: (product: Product, quantity: number) => void }) {
  const { width } = useWindowDimensions();
  const columns = width >= 1024 ? 4 : width >= 760 ? 3 : 2;
  const gap = width >= 760 ? 16 : 10;
  const usableWidth = Math.min(width, 1220) - (width >= 760 ? 64 : 32);
  const tileWidth = Math.floor((usableWidth - gap * (columns - 1)) / columns);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const products = useRemote<Page<Product>>(publicApi,
    `/locations/${source.id}/products?page=${page}&q=${encodeURIComponent(query)}`, revision);
  return <>
    <View style={[styles.catalogHead, width >= 760 && styles.catalogHeadWide]}>
      <Text accessibilityRole="header" style={styles.catalogTitle}>Shop groceries</Text>
      <View style={width >= 760 ? styles.searchWide : undefined}>
        <Field label="Find a grocery" hideLabel placeholder="Find a grocery" value={query}
          onChangeText={(value) => { setQuery(value); setPage(1); }} maxLength={100} />
      </View>
    </View>
    {!query.trim() && <View style={styles.hero}>
      <MarketPhoto wide={width >= 760} />
      <View style={styles.heroCopy}>
        <Text style={styles.display}>Fresh groceries, closer to home</Text>
      </View>
    </View>}
    <Feedback {...products} refresh={() => setRevision((value) => value + 1)} />
    {products.data?.items.length === 0 && <Card><TextLine>No groceries match your search.</TextLine></Card>}
    <View style={[styles.catalog, { gap }]}>
      {products.data?.items.map((product) => {
        const quantity = cart.find((line) => line.product.id === product.id)?.quantity ?? 0;
        const full = quantity === 0 && cart.length >= 20;
        return <View style={[styles.tile, { width: tileWidth }]} key={product.id}>
          <ProductPhoto name={product.name} />
          <View style={styles.tileContent}>
            <Text style={styles.productName}>{product.name}</Text>
            <TextLine muted>{product.unit} · {product.available ? `${product.available} available` : 'Out of stock'}</TextLine>
            <Text style={styles.price}>{formatLkr(product.priceMinor)}</Text>
            <Button label={full ? 'Basket limit reached' : quantity ? `Add more (${quantity})` : 'Add to basket'}
              accessibilityLabel={`Add ${product.name}`} disabled={full || quantity >= Math.min(99, product.available)}
              onPress={() => update(product, quantity + 1)} />
          </View>
        </View>;
      })}
    </View>
    <Pager data={products.data} page={page} move={setPage} />
  </>;
}

function Checkout({ source, cart, auth, complete }: {
  source: Location; cart: CartLine[]; auth: CustomerSession; complete: (id: string) => void;
}) {
  const [areaPage, setAreaPage] = useState(1);
  const [selectedArea, setSelectedArea] = useState<Area>();
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [confirmed, setConfirmed] = useState<{ signature: string; quote: Quote }>();
  const [revision, setRevision] = useState(0);
  const [pendingOrder, setPendingOrder] = useState<{ body: CheckoutBody; quote: Quote }>();
  const uncertain = Boolean(pendingOrder);
  const action = useAction();
  const areas = useRemote<Page<Area>>(publicApi, `/delivery-areas?page=${areaPage}`, revision);
  const area = selectedArea ?? areas.data?.items[0];
  const draft = {
    locationId: source.id, areaId: area?.id,
    items: cart.map(({ product, quantity }) => ({ productId: product.id, quantity }))
      .sort((left, right) => left.productId.localeCompare(right.productId)),
  };
  const signature = JSON.stringify(draft);
  const confirmedQuote = pendingOrder?.quote ?? (confirmed?.signature === signature ? confirmed.quote : undefined);
  const canSubmit = Boolean(auth.session && (pendingOrder
    || (area && address.trim().length >= 5 && /^\+?[\d][\d ()-]{7,23}$/.test(phone.trim()))));

  function submit() {
    const user = auth.session?.user;
    if (!user || !canSubmit) return;

    void action.run(async () => {
      if (!confirmedQuote) {
        const { quote } = await auth.api<{ quote: Quote }>('/checkout/quote', { method: 'POST', body: draft });
        setConfirmed({ signature, quote });
        return;
      }

      const body = pendingOrder?.body
        ?? { ...draft, quoteVersion: confirmedQuote.quoteVersion, deliveryAddress: address.trim(), contactPhone: phone.trim() };
      try {
        const { order } = await idempotent<{ order: Order }>(auth.api, 'checkout', user.id, '/orders', body);
        complete(order.id);
      } catch (error) {
        if (error instanceof ApiError && error.status < 500) {
          if (error.status !== 401 && error.status !== 429) setPendingOrder(undefined);
          if (error.code === 'QUOTE_CHANGED' || error.code === 'STOCK_UNAVAILABLE') setConfirmed(undefined);
        } else {
          setPendingOrder({ body, quote: confirmedQuote });
        }
        throw error;
      }
    });
  }

  return <View style={styles.basketLines}>
    <Card>
    <Label>Delivery details</Label>
    <Label>Delivery area</Label>
    <Feedback {...areas} refresh={() => setRevision((value) => value + 1)} />
    {areas.data?.items.length === 0 && <TextLine muted>No delivery areas are currently available.</TextLine>}
    <Row>
      {areas.data?.items.map((item) => <Button key={item.id} label={item.name} secondary disabled={action.busy || uncertain}
        selected={area?.id === item.id} onPress={() => setSelectedArea(item)} />)}
    </Row>
    <Pager data={areas.data} page={areaPage} move={(page) => { if (!action.busy && !uncertain) setAreaPage(page); }} />
    <Field label="Street address" value={address} onChangeText={setAddress} autoComplete="street-address"
      maxLength={300} multiline editable={!action.busy && !uncertain} />
    <Field label="Contact phone" value={phone} onChangeText={setPhone} autoComplete="tel"
      maxLength={25} keyboardType="phone-pad" editable={!action.busy && !uncertain} />
    </Card>
    <Card tone="summary">
    <Label>Payment and total</Label>
    <TextLine muted>Cash on delivery</TextLine>
    {confirmedQuote && <View style={styles.quote}>
      <View style={styles.summaryLine}><TextLine>Items</TextLine><TextLine>{formatLkr(confirmedQuote.subtotalMinor)}</TextLine></View>
      <View style={styles.summaryLine}><TextLine>Delivery fee</TextLine><TextLine>{formatLkr(confirmedQuote.feeMinor)}</TextLine></View>
      <View style={styles.summaryLine}><Label>Total</Label><Label>{formatLkr(confirmedQuote.totalMinor)}</Label></View>
    </View>}
    <Feedback error={action.error} />
    {uncertain && <TextLine muted>If the connection was interrupted, retry this checkout or check My orders before placing another order.</TextLine>}
    <Button label={action.busy ? 'Please wait…' : confirmedQuote ? 'Place order' : 'Review total'} disabled={!canSubmit || action.busy}
      onPress={submit} />
    </Card>
  </View>;
}

function Tracking({ auth, initialId }: { auth: CustomerSession; initialId: string }) {
  const { width } = useWindowDimensions();
  const [selected, setSelected] = useState(initialId);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const action = useAction();
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') setRevision((value) => value + 1);
    });
    return () => listener.remove();
  }, []);
  const orders = useRemote<Page<OrderSummary>>(auth.api, `/orders?page=${page}`, revision);
  const details = useRemote<{ order: Order }>(auth.api, selected ? `/orders/${selected}` : null, revision);
  const order = details.data?.order;

  return <>
    <Heading title="My orders" />
    <View style={[styles.basketLayout, width >= 760 && styles.basketWide]}>
    <View style={styles.basketLines}><Card>
    <View style={styles.summaryLine}><Label>Order history</Label><Button label="Refresh orders" secondary onPress={refresh} /></View>
    <Feedback {...orders} refresh={refresh} />
    {orders.data?.items.length === 0 && <TextLine muted>Orders will appear here after checkout.</TextLine>}
    {orders.data?.items.map((item) => <View key={item.id} style={styles.basketItem}>
      <Row><Label>{item.location.name}</Label><Status status={item.status} /></Row>
      <TextLine muted>#{item.id.slice(0, 8)} · {formatLkr(item.totalMinor)}</TextLine>
      <Button label={`View order #${item.id.slice(0, 8)}`} secondary selected={selected === item.id}
        onPress={() => { setSelected(item.id); setConfirmCancel(false); action.clear(); }} />
    </View>)}
    <Pager data={orders.data} page={page} move={setPage} />
    </Card></View>
    {selected && <View style={width >= 760 && styles.checkoutWide}><Card>
      <Label>Order #{selected.slice(0, 8)}</Label>
      <Feedback {...details} refresh={refresh} />
      {order && <>
        <OrderInfo order={order} contact />
        <Label>Updates</Label>
        <View style={styles.timeline}>{order.history.map((event, index) => <View key={`${event.at}-${index}`} style={styles.timelineRow}>
          <Label>{event.action === 'assign' ? 'Rider assigned' : statusLabels[event.status]}</Label>
          <TextLine muted>{new Date(event.at).toLocaleString()}</TextLine>
        </View>)}</View>
        {['placed', 'packing', 'ready'].includes(order.status) && (confirmCancel
          ? <Row>
            <Button label="Confirm cancellation" disabled={action.busy} onPress={() => {
              const user = auth.session?.user;
              if (!user) return;
              void action.run(async () => {
                await idempotent(auth.api, 'cancel', user.id, `/orders/${order.id}/cancel`, {});
                setConfirmCancel(false);
                refresh();
              });
            }} />
            <Button label="Keep order" secondary onPress={() => setConfirmCancel(false)} />
          </Row>
          : <Button label="Cancel order" secondary onPress={() => setConfirmCancel(true)} />)}
      </>}
      <Feedback error={action.error} />
    </Card></View>}
    </View>
  </>;
}

const styles = StyleSheet.create({
  masthead: { gap: 12, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' },
  mastheadWide: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 3 },
  nav: { flexDirection: 'row', justifyContent: 'space-evenly', gap: 4, flexWrap: 'wrap' },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandMark: { width: 39, height: 39, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.green },
  brandLetter: { color: palette.white, fontSize: 22, fontWeight: '800' },
  brandName: { fontSize: 20, letterSpacing: -0.6, fontWeight: '800', color: palette.ink },
  hero: { overflow: 'hidden', borderRadius: 16, backgroundColor: palette.green },
  heroCopy: { paddingHorizontal: 16, paddingVertical: 10 },
  display: { color: palette.white, fontSize: 19, lineHeight: 25, fontWeight: '700' },
  sourcePicker: {
    gap: 9, backgroundColor: palette.white, borderColor: palette.border, borderWidth: 1, padding: 13, borderRadius: 17,
  },
  sourcePickerWide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  locationChoices: { gap: 6 },
  sourceLabel: { color: palette.muted, fontSize: 12, fontWeight: '700' },
  authPanel: { width: '100%', maxWidth: 930, alignSelf: 'center' },
  catalogHead: { gap: 10 },
  catalogHeadWide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  catalogTitle: { color: palette.ink, fontSize: 27, fontWeight: '800', letterSpacing: -0.9 },
  searchWide: { width: 300 },
  catalog: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch' },
  tile: { overflow: 'hidden', borderRadius: 17, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.white },
  tileContent: { flex: 1, justifyContent: 'flex-end', gap: 8, padding: 12 },
  productName: { color: palette.ink, fontSize: 16, fontWeight: '800', flexGrow: 1 },
  price: { color: palette.green, fontSize: 19, fontWeight: '800', letterSpacing: -0.45 },
  basketLayout: { gap: 14 },
  basketWide: { flexDirection: 'row', alignItems: 'flex-start' },
  basketLines: { flex: 1, gap: 10 },
  basketItem: { borderTopWidth: 1, borderColor: palette.border, paddingTop: 12, gap: 6 },
  summaryLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  checkoutPanel: { minWidth: 0 },
  checkoutWide: { width: '44%' },
  quote: { backgroundColor: palette.white, borderRadius: 12, gap: 8, padding: 12 },
  timeline: { borderLeftWidth: 2, borderColor: palette.pale, paddingLeft: 12, gap: 12 },
  timelineRow: { gap: 3 },
});
