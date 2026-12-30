import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import {
  ApiError, formatLkr, statusLabels, type Area, type Location, type Store, type Order,
  type OrderSummary, type Page, type Product, type Quote,
} from '@grocery/shared';
import {
  Button, Card, Feedback, Field, Heading, idempotent, Label, OrderInfo, Pager, palette, publicApi,
  Row, Shell, SignIn, Status, TextLine, useAction, useRemote, useSession,
} from '@grocery/mobile-ui';
import { StaffLinks } from './StaffLinks';
import { MarketPhoto } from './MarketPhotography';

import { Tracking } from './Tracking';
import { Community } from './Community';
import { accent, Deals, ShopDirectory, ShopHeader } from './Storefront';
import { AddressBook, Inbox, PinPicker, SaveAddress, usePreferences, type Address, type Settings } from './CustomerPreferences';
import { covers, distanceKm, findItems, mergeOrder, type CartLine, type Offer, type Point } from './shopping';
import { Compare, ProductImages, useCatalog } from './Catalog';

type CustomerSession = ReturnType<typeof useSession>;
type Tab = 'browse' | 'basket' | 'orders' | 'account' | 'inbox';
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
  const [location, setLocation] = useState<string>();
  const [browseRevision, setBrowseRevision] = useState(0);
  const [baskets, setBaskets] = useState<Record<string, CartLine[]>>({});
  const [newOrder, setNewOrder] = useState('');
  const [notice, setNotice] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const [codes, setCodes] = useState<Record<string, string>>({});
  const settings = usePreferences(auth);
  const locations = useRemote<{ stores: Store[] }>(publicApi, '/storefront', browseRevision);
  const deals = useRemote<{ offers: Offer[] }>(publicApi, '/offers', browseRevision);
  const stores = locations.data?.stores ?? [];
  const offers = deals.data?.offers ?? [];
  const source = stores.find(s => s.id === location) ?? stores.find(s => s.kind === kind);
  const cart = source ? baskets[source.id] ?? [] : [];
  const cartCount = Object.values(baskets).flat().reduce((count, line) => count + line.quantity, 0);
  const showsLogin = tab === 'account' || tab === 'orders' || (tab === 'basket' && cart.length > 0);

  function chooseKind(value: Location['kind']) {
    if (value === kind) return;
    setKind(value);
    setLocation(undefined);
    setTarget('');
  }

  function chooseStore(store: Store, productId = '') {
    setKind(store.kind);
    setLocation(store.id);
    setTarget(productId);
  }

  async function buyAgain(order: Order) {
    const store = stores.find(s => s.id === order.location.id);
    if (!store?.open) throw new Error('This store is currently unavailable.');
    const found = await findItems(store.id, order.items.map(i => i.productId));
    const { lines, warnings } = mergeOrder(order, baskets[store.id] ?? [], found);
    if (!lines.length) throw new Error(warnings.join(' · '));
    setBaskets(values => ({ ...values, [store.id]: lines }));
    setNotice(['Review current prices before placing your order.', ...warnings].join(' · '));
    chooseStore(store);
    setTab('basket');
  }

  function updateBasket(product: Product, quantity: number) {
    if (!source) return;
    setLocation(source.id);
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
        {auth.session && <Button label="Notifications" secondary selected={tab === 'inbox'} onPress={() => setTab('inbox')} />}
        {auth.session ? <Button label="Log out" secondary disabled={accountAction.busy} onPress={() => {
          void accountAction.run(async () => {
            await auth.signOut();
            setNewOrder('');
            setBaskets({});
            setCodes({});
            setRecent([]);
            setNotice('');
            setTab('browse');
            setLocation(undefined);
            setKind('warehouse');
            setTarget('');
          });
        }} /> : !showsLogin && <Button label="Log in" onPress={() => setTab('account')} />}
      </Row>
    </View>
    <Feedback error={accountAction.error} />
    <StaffLinks />
    {auth.session && <Feedback error={settings.error} refresh={settings.refresh} />}
    {auth.session && tab === 'inbox' && <Inbox auth={auth} settings={settings} />}
    {tab === 'account' && <View style={styles.authPanel}>{authentication}</View>}
    {tab === 'browse' && <>
      <View style={[styles.sourcePicker, wide && styles.sourcePickerWide]}>
        <Row>
          <Button label="Warehouse" secondary selected={kind === 'warehouse'} onPress={() => chooseKind('warehouse')} />
          <Button label="Partner shops" secondary selected={kind === 'shop'} onPress={() => chooseKind('shop')} />
        </Row>
        {kind === 'warehouse' && <View style={styles.locationChoices}>
          <Row>{stores.filter(item => item.kind === kind).map(item => <Button key={item.id} label={item.name} secondary
            selected={source?.id === item.id} onPress={() => chooseStore(item)} />)}</Row>
        </View>}
      </View>
      <Feedback {...locations} refresh={() => setBrowseRevision(n => n + 1)} />
      {locations.data && !source && <TextLine muted>No active locations are available.</TextLine>}
      {kind === 'shop' && <ShopDirectory stores={stores} current={source} settings={settings} offers={offers}
        choose={chooseStore} signIn={() => setTab('account')} />}
      {source?.kind === 'shop' && <ShopHeader store={source} />}
      <Feedback {...deals} refresh={() => setBrowseRevision(n => n + 1)} />
      {!target && <Deals stores={stores} offers={offers.filter(o => kind === 'warehouse' || o.locationId === source?.id)}
        view={(store, deal) => {
          chooseStore(store, deal.productId);
          if (deal.code) setCodes(values => ({ ...values, [store.id]: deal.code! }));
        }} />}
      {source && <Browse key={source.id + target} source={source} stores={stores} cart={cart} update={updateBasket}
        target={target} choose={chooseStore} recent={recent} offers={offers} auth={auth}
        remember={item => setRecent(values => [item, ...values.filter(v => v !== item)].slice(0, 5))} />}
    </>}

    {tab === 'basket' && <>
      <Heading title="Your basket" eyebrow={source?.name} />
      <Row>{stores.filter(s => baskets[s.id]?.length).map(s => <Button key={s.id} secondary selected={source?.id === s.id}
        label={s.name + ' (' + baskets[s.id]!.reduce((sum, line) => sum + line.quantity, 0) + ')'}
        onPress={() => chooseStore(s)} />)}</Row>
      {cartCount > cart.reduce((sum, line) => sum + line.quantity, 0) &&
        <TextLine muted>Each store has a separate checkout and delivery fee.</TextLine>}
      {!!notice && <TextLine>{notice}</TextLine>}
      {!cart.length ? <Card><TextLine>Your basket is empty.</TextLine><Button label="Browse groceries" onPress={() => setTab('browse')} /></Card>
        : <View style={[styles.basketLayout, wide && styles.basketWide]}>
          <View style={styles.basketLines}><Card>
            <Label>Items in your basket</Label>
            {cart.map(({ product, quantity }) => <View key={product.id} style={[styles.basketItem, { flexDirection: 'row', alignItems: 'center', gap: 16 }]}>
            <View style={{ flex: 1, gap: 6 }}>
            <Label>{product.name}</Label><TextLine muted>{product.unit} · {formatLkr(product.priceMinor * quantity)}</TextLine>
            <Row>
              <Button label="−" accessibilityLabel={`Remove one ${product.name}`} secondary onPress={() => updateBasket(product, quantity - 1)} />
              <TextLine>Quantity {quantity}</TextLine>
              <Button label="+" accessibilityLabel={`Add one ${product.name}`} secondary disabled={quantity >= Math.min(99, product.available)}
                onPress={() => updateBasket(product, quantity + 1)} />
            </Row>
            </View>
            <View style={{ width: 88, borderRadius: 14, overflow: 'hidden' }}>
              <ProductImages product={product} />
            </View>
            </View>)}
            <View style={styles.summaryLine}><Label>Items subtotal</Label><Label>{formatLkr(
              cart.reduce((total, { product, quantity }) => total + product.priceMinor * quantity, 0),
            )}</Label></View>
          </Card></View>
          <View style={[styles.checkoutPanel, wide && styles.checkoutWide]}>
          {auth.session && source ? <Checkout key={source.id} source={source} cart={cart} auth={auth} settings={settings}
            code={codes[source.id] ?? ''} setCode={v => setCodes(values => ({ ...values, [source.id]: v }))} complete={(id) => {
            setNotice('');
            setCodes(values => ({ ...values, [source.id]: '' }));
            setBaskets((values) => ({ ...values, [source.id]: [] }));
            setNewOrder(id);
            setTab('orders');
          }} /> : authentication}
          </View>
        </View>}
    </>}
    {tab === 'orders' && (auth.session
      ? <Orders auth={auth} initialId={newOrder} buyAgain={buyAgain} />
      : authentication)}
  </Shell>;
}

function Browse({ source, stores, cart, update, target, choose, recent, remember, offers, auth }: {
  source: Store; stores: Store[]; cart: CartLine[]; update: (product: Product, quantity: number) => void;
  target: string; choose: (store: Store, id?: string) => void; recent: string[]; remember: (value: string) => void;
  offers: Offer[]; auth: CustomerSession;
}) {
  const { width } = useWindowDimensions();
  const columns = source.cardStyle === 'wide' ? (width >= 760 ? 2 : 1) :
    (width >= 1024 ? 4 : width >= 760 ? 3 : 2) + Number(source.cardStyle === 'compact' && width >= 760);
  const gap = width >= 760 ? 16 : 10;
  const usableWidth = Math.min(width, 1220) - (width >= 760 ? 64 : 32);
  const tileWidth = Math.floor((usableWidth - gap * (columns - 1)) / columns);
  const [query, setQuery] = useState('');
  const [featured, setFeatured] = useState(false);
  const [compare, setCompare] = useState<Product>();
  const [expanded, setExpanded] = useState('');
  const products = useCatalog(source, target, query, featured);
  const colour = accent(source);
  function search(value: string) {
    setQuery(value);
    setFeatured(false);
    products.setPage(1);
    setCompare(undefined);
  }
  function view(product: Product) {
    setExpanded(expanded === product.id ? '' : product.id);
    if (auth.session && expanded !== product.id) {
      void auth.api('/community', { method: 'POST', body: { action: 'view', locationId: source.id, productId: product.id } })
        .catch(() => undefined); // Analytics must never block shopping.
    }
  }
  return <>
    <View style={[styles.catalogHead, width >= 760 && styles.catalogHeadWide]}>
      <Text accessibilityRole="header" style={[styles.catalogTitle, { color: colour }]}>Shop groceries</Text>
      {target ? <Button label="All products" secondary onPress={() => choose(source)} /> :
        <View style={width >= 760 ? styles.searchWide : undefined}>
          <Field label="Find a grocery" hideLabel placeholder="Find a grocery" value={query} onChangeText={search}
            onSubmitEditing={() => { if (query.trim()) remember(query.trim()); }} maxLength={100} />
        </View>}
    </View>
    {!target && <Row>
      {!!source.featured?.length && <Button label="Featured" secondary selected={featured}
        onPress={() => { search(''); setFeatured(!featured); }} />}
      {source.featuredCategories?.split(',').map(c => c.trim()).filter(Boolean).map(c =>
        <Button key={c} label={c} secondary selected={query === c} onPress={() => search(query === c ? '' : c)} />)}
    </Row>}
    {!target && !query && recent.length > 0 && <Row><TextLine muted>Recent</TextLine>
      {recent.map(q => <Button key={q} label={q} secondary onPress={() => search(q)} />)}</Row>}
    {!!query && <Row><Button label="Clear search" secondary onPress={() => search('')} />
      {products.data?.items.slice(0, 4).map(p => <Button key={p.id} label={p.name} secondary
        onPress={() => { remember(p.name); search(p.name); }} />)}</Row>}
    {!query.trim() && !target && source.kind === 'warehouse' && <View style={styles.hero}>
      <MarketPhoto wide={width >= 760} />
      <View style={styles.heroCopy}>
        <Text style={styles.display}>Fresh groceries, closer to home</Text>
      </View>
    </View>}
    <Feedback {...products} />
    {products.data?.items.length === 0 && <Card><TextLine>{target ? 'This product is unavailable.'
      : products.data.hasMore ? 'No matches in this set. Select Next to continue searching.' : 'No groceries match your search.'}</TextLine></Card>}
    {compare && <Compare product={compare} stores={stores} choose={choose} auth={auth} />}
    <View style={[styles.catalog, { gap }]}>
      {products.data?.items.map((product) => {
        const quantity = cart.find((line) => line.product.id === product.id)?.quantity ?? 0;
        const full = quantity === 0 && cart.length >= 20;
        const offer = offers.find(o => o.locationId === source.id && o.productId === product.id && Date.parse(o.endsAt) > Date.now());
        return <View style={[styles.tile, { width: tileWidth, borderColor: colour }]} key={product.id}>
          <ProductImages product={product} />
          <View style={[styles.tileContent, source.cardStyle === 'compact' && { padding: 8, gap: 5 }]}>
            <Text style={styles.productName}>{product.name}</Text>
            <TextLine muted>{product.unit} · {product.available ? `${product.available} available` : 'Out of stock'}</TextLine>
            <Text style={[styles.price, { color: colour }]}>{formatLkr(product.priceMinor)}</Text>
            {offer && <Text style={{ color: colour }}>{offer.title} · {formatLkr(offer.priceMinor)} {offer.code}</Text>}
            <Button label={full ? 'Basket limit reached' : quantity ? `Add more (${quantity})` : 'Add to basket'}
              accessibilityLabel={`Add ${product.name}`} disabled={!source.open || full || quantity >= Math.min(99, product.available)}
              onPress={() => { if (query.trim()) remember(query.trim()); update(product, quantity + 1); }} />
            <Button label={expanded === product.id ? 'Hide details' : 'Details'} secondary onPress={() => view(product)} />
            {expanded === product.id && <>
              <TextLine>{product.description || product.category || product.name}</TextLine>
              {!!offer && <TextLine>{offer.description}</TextLine>}
              <Button label="Compare prices" secondary selected={compare?.id === product.id}
                onPress={() => setCompare(compare?.id === product.id ? undefined : product)} />
            </>}
          </View>
        </View>;
      })}
    </View>
    <Pager data={products.data} page={products.page} move={p => products.setPage(p > products.page ? (products.data?.page ?? products.page) + 1 : p)} />
  </>;
}

function Checkout({ source, cart, auth, complete, settings, code, setCode }: {
  source: Store; cart: CartLine[]; auth: CustomerSession; complete: (id: string) => void;
  settings: Settings; code: string; setCode: (value: string) => void;
}) {
  const [areaPage, setAreaPage] = useState(1);
  const [selectedArea, setSelectedArea] = useState<string>();
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [instructions, setInstructions] = useState('');
  const [pin, setPin] = useState<Point>();
  const initialized = useRef(false);
  function select(saved: Address) {
    setSelectedArea(saved.areaId);
    setAddress(saved.address);
    setPhone(saved.phone);
    setInstructions(saved.instructions ?? '');
    setPin(saved.latitude != null && saved.longitude != null
      ? { latitude: saved.latitude, longitude: saved.longitude } : undefined);
  }
  useEffect(() => {
    if (initialized.current || !settings.data) return;
    initialized.current = true;
    const saved = settings.data.addresses.find(a => a.isDefault);
    if (saved && !address && !phone && !selectedArea && !instructions && !pin) select(saved);
  }, [settings.data, address, phone, selectedArea, instructions, pin]);
  const [confirmed, setConfirmed] = useState<{ signature: string; quote: Quote }>();
  const [revision, setRevision] = useState(0);
  const [pendingOrder, setPendingOrder] = useState<{ body: CheckoutBody; quote: Quote }>();
  const uncertain = Boolean(pendingOrder);
  const action = useAction();
  const areas = useRemote<Page<Area>>(publicApi, `/delivery-areas?page=${areaPage}`, revision);
  const areaId = selectedArea ?? areas.data?.items.find(a => covers(source, a.id))?.id;
  const distance = pin && distanceKm(pin, source);
  const tooFar = source.radiusKm != null && distance !== undefined && distance > source.radiusKm;
  const deliveryAddress = [address.trim(), instructions.trim()].filter(Boolean).join('\n');
  const draft = {
    locationId: source.id, areaId, ...pin, ...(code.trim() && { code: code.trim() }),
    items: cart.map(({ product, quantity }) => ({ productId: product.id, quantity }))
      .sort((left, right) => left.productId.localeCompare(right.productId)),
  };
  const signature = JSON.stringify(draft);
  const confirmedQuote = pendingOrder?.quote ?? (confirmed?.signature === signature ? confirmed.quote : undefined);
  const validAddress = Boolean(areaId && address.trim().length >= 5 && deliveryAddress.length <= 300
    && /^\+?\d[\d ()-]{7,23}$/.test(phone.trim()));
  const canSubmit = Boolean(auth.session && (pendingOrder || (source.open && areaId && covers(source, areaId)
    && validAddress && (!source.radiusKm || pin) && !tooFar)));
  const locked = action.busy || uncertain;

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
        ?? { ...draft, quoteVersion: confirmedQuote.quoteVersion, deliveryAddress, contactPhone: phone.trim() };
      try {
        const { order } = await idempotent<{ order: Order }>(auth.api, 'checkout', user.id, '/orders', body);
        complete(order.id);
      } catch (error) {
        if (error instanceof ApiError && error.status < 500) {
          if (error.status !== 401 && error.status !== 429) setPendingOrder(undefined);
          if (error.status !== 401 && error.status !== 429) setConfirmed(undefined);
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
    {!source.open && <TextLine>Store closed. Please check back later.</TextLine>}
    <AddressBook settings={settings} select={select} disabled={locked} />
    <Label>Delivery area</Label>
    <Feedback {...areas} refresh={() => setRevision((value) => value + 1)} />
    {areas.data?.items.length === 0 && <TextLine muted>No delivery areas are currently available.</TextLine>}
    <Row>
      {areas.data?.items.map(item => <Button key={item.id} label={item.name} secondary disabled={locked || !covers(source, item.id)}
        selected={areaId === item.id} onPress={() => { setSelectedArea(item.id); setPin(undefined); }} />)}
    </Row>
    <Pager data={areas.data} page={areaPage} move={(page) => { if (!action.busy && !uncertain) setAreaPage(page); }} />
    {(!areaId || !covers(source, areaId)) && areas.data && <TextLine>Choose a supported delivery area for this store.</TextLine>}
    {areaId && !areas.data?.items.some(a => a.id === areaId) && <TextLine muted>Using a delivery area from another page.</TextLine>}
    <Field label="Street address" value={address} onChangeText={setAddress} autoComplete="street-address"
      maxLength={300} multiline editable={!action.busy && !uncertain} />
    <Field label="Contact phone" value={phone} onChangeText={setPhone} autoComplete="tel"
      maxLength={25} keyboardType="phone-pad" editable={!locked} />
    <Field label="Delivery instructions or landmark" value={instructions} onChangeText={setInstructions}
      maxLength={300} editable={!locked} />
    {deliveryAddress.length > 300 && <TextLine>Address and instructions must fit in 300 characters.</TextLine>}
    <PinPicker key={String(locked)} store={source} pin={pin} setPin={setPin} disabled={locked} />
    {tooFar && <TextLine>This pin is outside the store’s delivery radius.</TextLine>}
    {areaId && <SaveAddress settings={settings} disabled={locked || !validAddress}
      draft={{ address: address.trim(), phone: phone.trim(), instructions: instructions.trim(), areaId, ...pin }} />}
    </Card>
    <Card tone="summary">
    <Label>Payment and total</Label>
    <TextLine muted>Cash on delivery · Target 15 min after pickup</TextLine>
    <Field label="Promo code (optional)" value={code} onChangeText={setCode} maxLength={32}
      autoCapitalize="characters" autoCorrect={false} editable={!locked} />
    {!confirmedQuote && <TextLine muted>Review your total to confirm current prices, discounts and delivery fees.</TextLine>}
    {confirmedQuote && <View style={styles.quote}>
      {!!confirmedQuote.discountMinor && <>
        <TextLine>Before discounts · {formatLkr((confirmedQuote.originalMinor ?? confirmedQuote.subtotalMinor)
          + (confirmedQuote.originalFeeMinor ?? confirmedQuote.feeMinor))}</TextLine>
        <Label>You save {formatLkr(confirmedQuote.discountMinor)} {confirmedQuote.code}</Label>
      </>}
      {confirmedQuote.items.map(line => <TextLine key={line.productId}>{line.name} × {line.quantity} · {formatLkr(line.priceMinor * line.quantity)}</TextLine>)}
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

function Orders({ auth, initialId, buyAgain }: {
  auth: CustomerSession; initialId: string; buyAgain: (order: Order) => Promise<void>;
}) {
  const { width } = useWindowDimensions();
  const [selected, setSelected] = useState(initialId);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const action = useAction();
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') setRevision((value) => value + 1);
    });
    return () => listener.remove();
  }, []);
  const notices = useRemote<{items:{id:number;message:string}[]}>(auth.api,'/notifications',revision);
  const orders = useRemote<Page<OrderSummary>>(auth.api, `/orders?page=${page}`, revision);
  const details = useRemote<{ order: Order }>(auth.api, selected ? `/orders/${selected}` : null, revision);
  const order = details.data?.order;

  return <>
    <Heading title="My orders" />
    {notices.data?.items.slice(0,5).map(item=><TextLine key={item.id}>{item.message}</TextLine>)}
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
        {auth.session && <>
          {['placed', 'packing', 'ready', 'picked_up', 'out_for_delivery', 'delivery_failed'].includes(order.status)
            && <Tracking key={order.id} order={order} token={auth.session.token} onStatusChange={refresh} />}
          <Community key={'community-' + order.id} order={order} token={auth.session.token} />
        </>}
        {order.status === 'delivered' && <Button label="Buy again" secondary disabled={action.busy}
          onPress={() => void action.run(() => buyAgain(order))} />}
        {order.settlement && <Label>Paid {formatLkr(order.settlement.collectedMinor)} · {order.settlement.resolution}</Label>}
        {order.deliveryAttempts?.map(a=><View key={a.attemptNumber}>
          <TextLine>Attempt {a.attemptNumber} · {a.outcome} · {new Date(a.at).toLocaleString()} {a.recipientName}</TextLine>
          {a.items.map(i=><TextLine key={i.productId}>{order.items.find(line=>line.productId===i.productId)?.name} · {i.delivered} delivered · {i.returned} returned</TextLine>)}
        </View>)}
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
