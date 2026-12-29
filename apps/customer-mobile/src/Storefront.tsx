import { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, Card, Feedback, Field, Label, palette, publicApi, Row, TextLine, useAction, useRemote } from '@grocery/mobile-ui';
import { formatLkr, type Store } from '@grocery/shared';
import type { Settings } from './CustomerPreferences';
import { currentPin, distanceKm, matcher, media, type Offer, type Point } from './shopping';

const themes: Record<string, string> = {
  green: '#14553d', blue: '#124d83', orange: '#983711', purple: '#582c82',
  red: '#991c35', gold: '#775000', black: '#212329', rose: '#91225a',
};
export const accent = (store: Store) => themes[store.theme] ?? palette.green;
const rating = (store: Store) => store.reviewCount ? '★ ' + Number(store.rating).toFixed(1) + ' (' + store.reviewCount + ')' : 'New';

export function ShopDirectory({ stores, current, settings, choose, offers, signIn }: {
  stores: Store[]; current?: Store; settings: Settings; choose: (store: Store) => void;
  offers: Offer[]; signIn: () => void;
}) {
  const [query, setQuery] = useState('');
  const [letter, setLetter] = useState('');
  const [pin, setPin] = useState<Point>();
  const [open, setOpen] = useState(false);
  const [favs, setFavs] = useState(false);
  const [deals, setDeals] = useState(false);
  const [limit, setLimit] = useState(6);
  const gps = useAction();
  const match = matcher(query);
  const favourite = (id: string) => !!settings.data?.favourites.includes(id);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#';
  const initial = (name: string) => name.trim().toUpperCase().match(/^[A-Z]/)?.[0] ?? '#';
  const hasDeal = (id: string) => offers.some(o => o.locationId === id && Date.parse(o.endsAt) > Date.now());
  const results = stores.filter(s => s.kind === 'shop' && match(s.name, s.aliases)
    && (!open || s.open) && (!favs || favourite(s.id)) && (!deals || hasDeal(s.id)));
  const list = results.filter(s => !letter || initial(s.name) === letter)
    .map(s => ({ s, distance: pin && distanceKm(pin, s) }))
    .sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity) || a.s.name.localeCompare(b.s.name));
  return <Card>
    <Field label="Choose a shop" placeholder="Search shops · கடை · කඩය" value={query}
      onChangeText={v => { setQuery(v); setLetter(''); setLimit(6); }} maxLength={80} />
    <Row>
      <Button label="Open now" secondary selected={open} onPress={() => setOpen(!open)} />
      <Button label="Offers" secondary selected={deals} onPress={() => setDeals(!deals)} />
      <Button label="Favourites" secondary selected={favs} disabled={settings.busy}
        onPress={() => settings.data ? setFavs(!favs) : signIn()} />
      <Button label={pin ? 'Nearest first' : 'Nearby'} secondary selected={!!pin} disabled={gps.busy}
        onPress={() => pin ? setPin(undefined) : void gps.run(async () => setPin(await currentPin()))} />
    </Row>
    <Feedback error={gps.error} pending={gps.busy} />
    <View style={styles.directory}>
      <View style={styles.list}>
        <Row><Label>{list.length} shops {letter && ' · ' + letter}</Label>
          {!!letter && <Button label="All letters" secondary onPress={() => setLetter('')} />}</Row>
        {!list.length && <TextLine muted>No matches. Try another name or filter.</TextLine>}
        {list.slice(0, limit).map(({ s, distance }) => <View key={s.id} style={[styles.shop, { borderLeftColor: accent(s) }]}>
          <Row>
            {s.logoUrl && <Image style={styles.logo} source={{ uri: media(s.logoUrl) }} />}
            <Button label={s.name} secondary selected={current?.id === s.id} onPress={() => choose(s)} />
            <Button label={favourite(s.id) ? '♥' : '♡'} accessibilityLabel={(favourite(s.id) ? 'Unsave ' : 'Save ') + s.name}
              secondary selected={favourite(s.id)} disabled={settings.busy}
              onPress={() => settings.data ? void settings.save({ action: 'favourite', locationId: s.id, enabled: !favourite(s.id) }) : signIn()} />
          </Row>
          <TextLine muted>{s.open ? 'Open' : 'Closed'} · {rating(s)}
            {distance !== undefined && ' · ' + distance.toFixed(1) + ' km'}
            {hasDeal(s.id) && ' · Offers available'}</TextLine>
        </View>)}
        {list.length > limit && <Button label="More shops" secondary onPress={() => setLimit(limit + 6)} />}
      </View>
      <ScrollView style={styles.alphabet} nestedScrollEnabled keyboardShouldPersistTaps="handled">
        {[...alphabet].map(l => {
          const enabled = results.some(s => initial(s.name) === l);
          return <Pressable key={l} accessibilityRole="button" accessibilityLabel={'Shops starting with ' + l}
            accessibilityState={{ selected: l === letter, disabled: !enabled }} disabled={!enabled}
            onPress={() => { setLetter(l === letter ? '' : l); setLimit(6); }}>
            <Text style={[styles.letter, !enabled && styles.dim, letter === l && styles.active]}>{l}</Text>
          </Pressable>;
        })}
      </ScrollView>
    </View>
  </Card>;
}

interface Review { id: string; rating: number; comment: string; reply: string | null }
export function ShopHeader({ store }: { store: Store }) {
  const [show, toggle] = useState(false);
  const reviews = useRemote<{reviews: Review[]}>(publicApi, show ? '/community/reviews/' + store.id : null);
  return <>
    <View style={[styles.cover, { backgroundColor: accent(store) }]}>
      {store.bannerUrl && <Image style={styles.banner} source={{ uri: media(store.bannerUrl) }} />}
      <View style={styles.copy}>
        <Row>{store.logoUrl && <Image style={styles.logo} source={{ uri: media(store.logoUrl) }} />}
          <Text style={styles.title}>{store.name}</Text></Row>
        {!!store.slogan && <Text style={styles.slogan}>{store.slogan}</Text>}
        <Text style={styles.slogan}>{store.open ? 'Open now' : 'Closed · Browse only'} · {rating(store)}</Text>
      </View>
    </View>
    <Row><Button label={show ? 'Hide reviews' : 'Shop reviews'} secondary onPress={() => toggle(!show)} /></Row>
    {show && <Card>
      <Feedback {...reviews} />
      {reviews.data?.reviews.length === 0 && <TextLine>No published reviews yet.</TextLine>}
      {reviews.data?.reviews.map(r => <View key={r.id}>
        <Label>★ {r.rating} / 5</Label><TextLine>{r.comment}</TextLine>
        {!!r.reply && <TextLine muted>Shop response · {r.reply}</TextLine>}
      </View>)}
    </Card>}
  </>;
}

function countdown(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}

export function Deals({ stores, offers, view }: {
  stores: Store[]; offers: Offer[]; view: (store: Store, deal: Offer) => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!offers.length) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [offers.length]);
  const available = offers.filter(o => Date.parse(o.endsAt) > now && stores.some(s => s.id === o.locationId));
  if (!available.length) return null;
  return <View style={styles.list}>
    <Label>Flash deals & offers</Label>
    <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={{ gap: 12 }}>
      {available.map(deal => {
        const store = stores.find(s => s.id === deal.locationId)!;
        return <View key={deal.id} style={[styles.deal, { backgroundColor: accent(store) }]}>
          <Text style={styles.slogan}>{store.name} · {countdown(Date.parse(deal.endsAt) - now)} left</Text>
          {deal.bannerUrl && <Image accessibilityLabel={deal.title} source={{uri:media(deal.bannerUrl)}} style={{width:'100%',aspectRatio:1200/420,borderRadius:8}}/>}
          <Text style={styles.title}>{deal.title}</Text>
          <Text style={styles.slogan}>{deal.description}</Text>
          {deal.originalMinor > deal.priceMinor && <Text style={styles.slogan}>
            <Text style={{ textDecorationLine: 'line-through' }}>{formatLkr(deal.originalMinor)}</Text>   {formatLkr(deal.priceMinor)}
          </Text>}
          {deal.code && <Text style={styles.slogan}>Code · {deal.code}</Text>}
          <Button label="View deal" accessibilityLabel={'View ' + deal.title + ' at ' + store.name}
            secondary onPress={() => view(store, deal)} />
        </View>;
      })}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  directory: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  list: { flex: 1, gap: 10 },
  shop: { borderLeftWidth: 4, paddingLeft: 9, gap: 4 },
  alphabet: { flexGrow: 0, width: 42, maxHeight: 260, borderRadius: 12, backgroundColor: palette.soft },
  letter: { textAlign: 'center', fontWeight: '800', color: palette.green, lineHeight: 36 },
  dim: { opacity: 0.4 }, active: { backgroundColor: palette.pale },
  logo: { width: 44, height: 44, borderRadius: 22, backgroundColor: palette.white },
  cover: { borderRadius: 18, overflow: 'hidden' },
  banner: { width: '100%', height: 154 },
  copy: { padding: 18, gap: 6 },
  title: { fontSize: 23, fontWeight: '800', color: palette.white, flexShrink: 1 },
  slogan: { fontSize: 15, color: palette.white },
  deal: { width: 260, borderRadius: 18, padding: 16, gap: 8, justifyContent: 'space-between' },
});
