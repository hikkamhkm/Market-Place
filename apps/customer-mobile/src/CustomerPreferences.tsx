import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Feedback, Field, Label, Row, TextLine, useAction, useRemote, type useSession } from '@grocery/mobile-ui';
import type { Store } from '@grocery/shared';
import { currentPin, distanceKm, type Point } from './shopping';

type Session = ReturnType<typeof useSession>;
export interface Address {
  id: string; label: string; address: string; phone: string; areaId: string;
  latitude?: number; longitude?: number; instructions?: string; isDefault: boolean;
}
interface Preferences { favourites: string[]; addresses: Address[]; marketing: boolean }

export function usePreferences(auth: Session) {
  const [revision, setRevision] = useState(0);
  const result = useRemote<Preferences>(auth.api, auth.session ? '/community' : null, revision);
  const action = useAction();
  const save = (body: object) => action.run(async () => {
    await auth.api('/community', { method: 'POST', body });
    setRevision(n => n + 1);
  });
  return { data: result.data, save, busy: result.pending || action.busy, error: action.error || result.error,
    refresh: () => { action.clear(); setRevision(n => n + 1); } };
}
export type Settings = ReturnType<typeof usePreferences>;

export function Inbox({ auth, settings }: { auth: Session; settings: Settings }) {
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    const interval = setInterval(refresh, 30000);
    return () => clearInterval(interval);
  }, []);
  const notices = useRemote<{items:{id:number;message:string;at:string}[]}>(auth.api, '/notifications', revision);
  return <Card>
    <Row><Label>Notifications</Label><Button label="Refresh" secondary onPress={refresh} /></Row>
    <Button label="Offers from favourite shops" secondary selected={!!settings.data?.marketing}
      disabled={!settings.data || settings.busy}
      onPress={() => void settings.save({ action: 'marketing', enabled: !settings.data?.marketing })} />
    <TextLine muted>Promotions {settings.data?.marketing ? 'on' : 'off'} · Order updates always on</TextLine>
    <Feedback {...notices} refresh={refresh} />
    {!notices.data?.items.length && !notices.pending && !notices.error && <TextLine>No notifications yet.</TextLine>}
    {notices.data?.items.map(item => <View key={item.id}>
      <TextLine>{item.message}</TextLine>
      <TextLine muted>{new Date(item.at).toLocaleString()}</TextLine>
    </View>)}
  </Card>;
}

export function AddressBook({ settings, select, disabled }: {
  settings: Settings; select: (value: Address) => void; disabled: boolean;
}) {
  return <>{settings.data?.addresses.map(value => <Row key={value.id}>
    <Button label={value.label + (value.isDefault ? ' · Default' : '') + ' · ' + value.address} secondary
      disabled={disabled} onPress={() => select(value)} />
    <Button label="Remove" accessibilityLabel={'Remove ' + value.label} secondary disabled={disabled || settings.busy}
      onPress={() => void settings.save({ action: 'deleteAddress', id: value.id })} />
  </Row>)}</>;
}

export function SaveAddress({ settings, draft, disabled }: {
  settings: Settings; draft: Omit<Address, 'id' | 'label' | 'isDefault'>; disabled: boolean;
}) {
  const [label, setLabel] = useState('Home');
  const [isDefault, setDefault] = useState(false);
  const [expanded, expand] = useState(false);
  return <>
    <Button label={expanded ? 'Close address form' : 'Save this address'} secondary disabled={disabled && !expanded}
      onPress={() => expand(!expanded)} />
    {expanded && <>
      <Field label="Address label" value={label} onChangeText={setLabel} maxLength={30} />
      <Row>
        <Button label="Make default" secondary selected={isDefault} onPress={() => setDefault(!isDefault)} />
        <Button label="Save address" disabled={disabled || settings.busy || !label.trim()}
          onPress={() => void settings.save({ ...draft, action: 'address', label: label.trim(), isDefault })} />
      </Row>
    </>}
  </>;
}

export function PinPicker({ pin, setPin, disabled, store }: {
  pin?: Point; setPin: (point?: Point) => void; disabled: boolean; store: Store;
}) {
  const action = useAction();
  const distance = pin && distanceKm(pin, store);
  const [manual, setManual] = useState(false);
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  return <>
    <TextLine muted>{store.radiusKm ? 'A delivery pin is required within ' + store.radiusKm + ' km.' : 'Optional delivery pin'}</TextLine>
    {pin && <TextLine>{pin.latitude.toFixed(5)}, {pin.longitude.toFixed(5)}
      {distance !== undefined && ' · ' + distance.toFixed(1) + ' km from shop'}</TextLine>}
    <Row>
      <Button label="Pin my location" secondary disabled={disabled || action.busy} onPress={() => {
        void action.run(async () => { setPin(await currentPin()); setManual(false); });
      }} />
      <Button label="Enter coordinates" secondary selected={manual} disabled={disabled || action.busy}
        onPress={() => setManual(!manual)} />
      {pin && <Button label="Clear pin" secondary disabled={disabled || action.busy} onPress={() => setPin()} />}
    </Row>
    {manual && <>
      <Field label="Latitude" value={lat} onChangeText={setLat} maxLength={14} />
      <Field label="Longitude" value={lng} onChangeText={setLng} maxLength={14} />
      <Button label="Use pin" disabled={disabled || action.busy || !lat.trim() || !lng.trim()
        || !(Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180)}
        onPress={() => { setPin({ latitude: Number(lat), longitude: Number(lng) }); setManual(false); action.clear(); }} />
    </>}
    <Feedback pending={action.busy} error={action.error} />
  </>;
}
