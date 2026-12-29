import { useCallback, useEffect, useState } from 'react';
import { DeliverySupport, GpsSender } from './DeliverySupport';
import { AppState, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { formatLkr, type Order, type OrderSummary, type Page } from '@grocery/shared';
import {
  Button, Card, Feedback, idempotent, Label, OrderInfo, Pager, palette, Row, Shell, SignIn, Status,
  TextLine, useAction, useRemote, useSession,
} from '@grocery/mobile-ui';

type RiderSession = ReturnType<typeof useSession>;
type DeliveryAction = 'pickup' | 'deliver' | 'fail-delivery';

const confirmation = {
  pickup: { prompt: 'Confirm you received the packed order from the pickup location.', button: 'Confirm pickup' },
  deliver: { prompt: 'Confirm that you handed over the order and received the amount shown below.', button: 'Confirm cash and delivery' },
  'fail-delivery': { prompt: 'Confirm the order could not be delivered. Follow dispatch instructions for returning it.', button: 'Confirm failed attempt' },
} satisfies Record<DeliveryAction, { prompt: string; button: string }>;

export function App() {
  const auth = useSession('rider');
  const account = useAction();
  return <Shell maxWidth={1050}>
    <View style={styles.banner}>
      <Text style={styles.bannerKicker}>Eastern Fresh</Text>
      <Text accessibilityRole="header" style={styles.bannerTitle}>Rider deliveries</Text>
      {auth.session
        ? <View style={styles.account}>
          <Text style={styles.bannerText}>{auth.session.user.name}</Text>
          <Button label="Sign out" secondary disabled={account.busy} onPress={() => { void account.run(auth.signOut); }} />
        </View>
        : <Text style={styles.bannerText}>View assigned pickups and record deliveries.</Text>}
    </View>
    {auth.session === undefined && !auth.restoreError ? <Feedback pending />
      : !auth.session ? <View style={styles.login}><SignIn portal="rider" fullPage signIn={auth.signIn} restoreError={auth.restoreError}
        retryRestore={auth.retryRestore} useAnotherAccount={auth.useAnotherAccount} /></View>
        : <>
          <Feedback error={account.error} />
          <Assignments auth={auth} />
        </>}
  </Shell>;
}

function Assignments({ auth }: { auth: RiderSession }) {
  const { width } = useWindowDimensions();
  const wide = width >= 820;
  const [selected, setSelected] = useState('');
  const [sharing,setSharing]=useState('');
  const stop=useCallback(()=>setSharing(''),[]);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') setRevision((value) => value + 1);
    });
    return () => listener.remove();
  }, []);

  const queue = useRemote<Page<OrderSummary>>(auth.api, `/rider/assignments?page=${page}`, revision);
  const assignment = selected ? <Assignment key={selected} auth={auth} id={selected} revision={revision} refresh={refresh}
    sharing={sharing} setSharing={setSharing} /> : null;
  return <>
    {!!sharing && <GpsSender api={auth.api} id={sharing} stop={stop}/>}
    <View style={[styles.workArea, wide && styles.workAreaWide]}>
    {!wide && assignment && <View style={styles.queue}>
      <Button label="Back to assignments" secondary onPress={() => setSelected('')} />
      {assignment}
    </View>}
    {(wide || !assignment) && <View style={[styles.queue, wide && styles.queueWide]}>
      <Row><Text accessibilityRole="header" style={styles.sectionTitle}>My assignments</Text>
        <Button label="Refresh assignments" secondary onPress={refresh} /></Row>
      <Feedback {...queue} refresh={refresh} />
      {queue.data?.items.length === 0 && <Card><TextLine muted>No active assignments.</TextLine></Card>}
      {!!queue.data?.items.length && <Card>
      {queue.data.items.map((item) => <View key={item.id} style={styles.queueRow}>
        <View style={styles.assignmentMeta}>
          <TextLine muted>#{item.id.slice(0, 8)}</TextLine><Status status={item.status} />
        </View>
        <Label>{item.location.name}</Label>
        <TextLine muted>Delivery area · {item.deliveryArea}</TextLine>
        <View style={styles.cashLine}><TextLine muted>Cash to collect</TextLine><Label>{formatLkr(item.totalMinor)}</Label></View>
        <Button label={`Open assignment #${item.id.slice(0, 8)}`} secondary selected={selected === item.id}
          onPress={() => setSelected(item.id)} />
      </View>)}
      </Card>}
      <Pager data={queue.data} page={page} move={setPage} />
    </View>}
    {wide && assignment && <View style={styles.detailWide}>{assignment}</View>}
  </View></>;
}

function Assignment({ auth, id, revision, refresh, sharing, setSharing }: {
  sharing:string; setSharing:(id:string)=>void;
  auth: RiderSession; id: string; revision: number; refresh: () => void;
}) {
  const [selected, setSelected] = useState<DeliveryAction>();
  const [recipientName, setRecipientName] = useState('');
  const [otp,setOtp]=useState('');
  const [deliveryNotes, setDeliveryNotes] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [signatureUrl, setSignatureUrl] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [attachmentUrl, setAttachmentUrl] = useState('');
  const [delivered, setDelivered] = useState<Record<string, string>>({});
  const [returned, setReturned] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const update = useAction();
  const details = useRemote<{ order: Order }>(auth.api, `/orders/${id}`, revision);
  const order = details.data?.order;
  const mayConfirm = order && selected && (selected === 'pickup' ? order.status === 'ready' : ['picked_up', 'out_for_delivery'].includes(order.status));

  const [failure, setFailure] = useState('');
  const collectedMinor = order ? order.feeMinor + order.items.reduce((sum,item) =>
    sum + item.priceMinor * Number(delivered[item.productId] ?? item.quantity),0) : 0;
  const invalid = order?.items.some(item => {
    const sent = delivered[item.productId] ?? String(item.quantity);
    const back = returned[item.productId] ?? '0';
    return !/^\d+$/.test(sent) || !/^\d+$/.test(back) || Number(sent)+Number(back)!==item.quantity;
  });

  function confirm(action: DeliveryAction) {
    const user = auth.session?.user;
    if (!user) return;
    void update.run(async () => {
      const deliveredItems = order?.items.map((item) => ({ productId: item.productId, deliveredQuantity: Number(delivered[item.productId] ?? item.quantity), returnedQuantity: Number(returned[item.productId] ?? 0) })) ?? [];
      const proof = { ...(deliveryNotes.trim() && { notes: deliveryNotes.trim() }), ...(photoUrl.trim() && { photoUrl: photoUrl.trim() }), ...(action === 'deliver' && signatureUrl.trim() && { signatureUrl: signatureUrl.trim() }), ...(latitude.trim() && { latitude: Number(latitude) }), ...(longitude.trim() && { longitude: Number(longitude) }), ...(action === 'deliver' && { deliveredItems }), ...(attachmentUrl.trim() && { issueAttachments: [{ url: attachmentUrl.trim(), type: 'photo' as const }] }) };
      const handover = otp ? {otp} : {};
      const body = action === 'pickup' ? handover : action === 'deliver'
        ? { cashCollected: true, collectedMinor, recipientName:recipientName.trim(), ...proof, ...handover }
        : { reason:failure.trim(), ...proof };
      await idempotent(auth.api, 'delivery', user.id, `/orders/${id}/${action}`, body);
      setOtp('');
      if (action!=='pickup' && sharing===id) setSharing('');
      setNotice(action === 'pickup' ? 'Pickup recorded.' : action === 'deliver' ? 'Delivery and cash collection recorded.' : 'Failed delivery attempt recorded.');
      setFailure(''); setRecipientName(''); setDeliveryNotes(''); setPhotoUrl(''); setSignatureUrl('');
      setLatitude(''); setLongitude(''); setAttachmentUrl(''); setDelivered({}); setReturned({});
      setSelected(undefined);
      refresh();
    });
  }

  return <Card>
    <Text accessibilityRole="header" style={styles.sectionTitle}>Assignment #{id.slice(0, 8)}</Text>
    <Feedback {...details} refresh={refresh} />
    {order && <>
      <OrderInfo order={order} contact />
      {['picked_up','out_for_delivery'].includes(order.status) &&
        <DeliverySupport api={auth.api} id={id} sharing={sharing} start={()=>setSharing(id)}/>}
      {order.cashStatus==='due' && selected!=='deliver' && <Label>Cash to collect · {formatLkr(order.totalMinor)}</Label>}
      {order.settlement && <Label>Received {formatLkr(order.settlement.collectedMinor)}</Label>}
      {order.deliveryAttempts?.map(a=><TextLine key={a.attemptNumber}>Attempt {a.attemptNumber} · {a.outcome} · {new Date(a.at).toLocaleString()}</TextLine>)}
      {mayConfirm && selected ? <>
        <TextLine>{confirmation[selected].prompt}</TextLine>
        {selected!=='fail-delivery' && <TextInput style={styles.input} value={otp} keyboardType="number-pad"
          accessibilityLabel="Handover code" maxLength={6} onChangeText={v=>setOtp(v.replace(/\D/g,''))}
          placeholder={selected==='pickup'?'Store code if enabled':'Customer code if enabled'}/>}
        {selected !== 'pickup' && <>
        {selected === 'fail-delivery' && <TextInput accessibilityLabel="Failure reason" placeholder="Failure reason" style={styles.input} value={failure} onChangeText={setFailure} />}
        {selected === 'deliver' && <TextInput accessibilityLabel="Recipient name" placeholder="Recipient name" value={recipientName} onChangeText={setRecipientName} style={styles.input} />}
        <TextInput accessibilityLabel="Delivery notes" placeholder="Notes (optional)" value={deliveryNotes} onChangeText={setDeliveryNotes} style={styles.input} />
        <TextInput accessibilityLabel="Photo proof URL" placeholder="Photo proof URL (optional)" value={photoUrl} onChangeText={setPhotoUrl} style={styles.input} autoCapitalize="none" />
        {selected === 'deliver' && <TextInput accessibilityLabel="Signature proof URL" placeholder="Signature proof URL (optional)" value={signatureUrl} onChangeText={setSignatureUrl} style={styles.input} autoCapitalize="none" />}
        <TextInput accessibilityLabel="Issue attachment URL" placeholder="Issue attachment URL (optional)" value={attachmentUrl} onChangeText={setAttachmentUrl} style={styles.input} autoCapitalize="none" />
        <Row><TextInput accessibilityLabel="Latitude" placeholder="Latitude" value={latitude} onChangeText={setLatitude} style={styles.input} keyboardType="decimal-pad" /><TextInput accessibilityLabel="Longitude" placeholder="Longitude" value={longitude} onChangeText={setLongitude} style={styles.input} keyboardType="decimal-pad" /></Row>
        {selected === 'deliver' && <TextLine>Item / ordered · Delivered · Returned</TextLine>}
        {selected === 'deliver' && order.items.map((item) => <Row key={item.productId}><TextLine>{item.name} / {item.quantity}</TextLine><TextInput accessibilityLabel={`${item.name} delivered quantity`} placeholder="Delivered" value={delivered[item.productId] ?? String(item.quantity)} onChangeText={(value) => setDelivered((current) => ({ ...current, [item.productId]: value }))} style={styles.quantityInput} keyboardType="number-pad" /><TextInput accessibilityLabel={`${item.name} returned quantity`} placeholder="Returned" value={returned[item.productId] ?? '0'} onChangeText={(value) => setReturned((current) => ({ ...current, [item.productId]: value }))} style={styles.quantityInput} keyboardType="number-pad" />
        </Row>)}
        {selected === 'deliver' && <Label>{invalid ? 'Delivered plus returned must equal ordered.' : 'Confirm cash of '+formatLkr(collectedMinor)}</Label>}
        </>}
        <Row>
          <Button label={confirmation[selected].button} disabled={update.busy || (selected === 'fail-delivery' && !failure.trim()) || (selected === 'deliver' && (!recipientName.trim() || invalid))} onPress={() => confirm(selected)} />
          <Button label="Go back" secondary disabled={update.busy} onPress={() => { setSelected(undefined); update.clear(); }} />
        </Row>
      </> : order.status === 'ready'
        ? <Button label="Record pickup" onPress={() => setSelected('pickup')} />
        : ['picked_up', 'out_for_delivery'].includes(order.status) && <Row>
          <Button label="Mark delivered" onPress={() => setSelected('deliver')} />
          <Button label="Report failed attempt" secondary onPress={() => setSelected('fail-delivery')} />
        </Row>}
      {order.status === 'delivery_failed' && <TextLine muted>Waiting for dispatch to reopen the delivery or confirm the return.</TextLine>}
    </>}
    <Feedback error={update.error} />
    {notice && <TextLine>{notice}</TextLine>}
  </Card>;
}

const styles = StyleSheet.create({
  banner: { padding: 20, borderRadius: 16, gap: 6, backgroundColor: palette.green },
  bannerKicker: { color: palette.pale, fontWeight: '700', fontSize: 13 },
  bannerTitle: { color: palette.white, fontSize: 30, fontWeight: '800', letterSpacing: -0.8 },
  bannerText: { color: palette.white, fontSize: 15, lineHeight: 22 },
  account: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 8 },
  login: { width: '100%', maxWidth: 930, alignSelf: 'center' },
  workArea: { gap: 15 },
  workAreaWide: { flexDirection: 'row', alignItems: 'flex-start' },
  queue: { gap: 12, minWidth: 0 },
  queueWide: { flex: 1 },
  queueRow: { borderTopWidth: 1, borderColor: palette.border, paddingTop: 12, gap: 6 },
  cashLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  input: { borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 10, backgroundColor: palette.white, minHeight: 42 },
  quantityInput: { borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 8, backgroundColor: palette.white, minHeight: 38, width: 86 },
  detailWide: { width: '53%' },
  sectionTitle: { color: palette.ink, fontSize: 21, fontWeight: '800', letterSpacing: -0.45 },
  assignmentMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
});
