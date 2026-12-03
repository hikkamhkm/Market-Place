import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { digestStringAsync, CryptoDigestAlgorithm, randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import {
  Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View, useWindowDimensions,
  type ImageSourcePropType, type TextInputProps,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ApiError, createApi, formatLkr, statusLabels, type Order, type OrderStatus, type Page, type User } from '@grocery/shared';

type MobileRole = 'customer' | 'rider';
type Session = { user: User; token: string };
type Api = ReturnType<typeof createApi>;
const base = process.env.EXPO_PUBLIC_API_URL
  ?? (Platform.OS === 'web' ? '' : Platform.OS === 'android' ? 'http://10.0.2.2:3000' : 'http://127.0.0.1:3000');
export const publicApi = createApi({ base });

const webStorage = new Map<string, string>();
const read = (key: string) => Platform.OS === 'web' ? Promise.resolve(webStorage.get(key) ?? null) : SecureStore.getItemAsync(key);
async function write(key: string, value: string) {
  if (Platform.OS === 'web') webStorage.set(key, value);
  else await SecureStore.setItemAsync(key, value);
}
async function remove(key: string) {
  if (Platform.OS === 'web') webStorage.delete(key);
  else await SecureStore.deleteItemAsync(key);
}

export async function idempotent<T>(api: Api, namespace: string, userId: string, route: string, body: object) {
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([userId, route, body]));
  const slot = `retry.${namespace}.${digest}`;
  const key = await read(slot) ?? randomUUID();
  await write(slot, key);
  let response: T;
  try {
    response = await api<T>(route, { method: 'POST', key, body });
  } catch (error) {
    if (error instanceof ApiError && error.status < 500 && error.status !== 401 && error.status !== 429) {
      await remove(slot).catch(() => undefined);
    }
    throw error;
  }
  // The server has confirmed the transaction. A local cleanup failure cannot undo it.
  await remove(slot).catch(() => undefined);
  return response;
}

export function useSession(role: MobileRole) {
  const key = `grocery.session.${role}`;
  const [session, setSession] = useState<Session | null>();
  const [restoreError, setRestoreError] = useState('');
  const [revision, setRevision] = useState(0);
  const api = useMemo(() => createApi({ base, token: session?.token }), [session?.token]);

  useEffect(() => {
    let current = true;
    async function restore() {
      const token = await read(key);
      if (!token) return null;
      const signedIn = createApi({ base, token });
      try {
        const { user } = await signedIn<{ user: User }>('/auth/me');
        if (user.role === role) return { user, token };
        await remove(key);
        return null;
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        await remove(key);
        return null;
      }
    }
    restore().then(
      (value) => { if (current) { setSession(value); setRestoreError(''); } },
      (error: Error) => { if (current) setRestoreError(error.message); },
    );
    return () => { current = false; };
  }, [key, revision, role]);

  async function signIn(email: string, password: string) {
    const result = await publicApi<Session>('/auth/login', { method: 'POST', body: { email, password, client: 'mobile' } });
    if (result.user.role !== role) {
      await createApi({ base, token: result.token })('/auth/logout', { method: 'POST' });
      throw new Error(`This account does not have access to the ${role} app.`);
    }
    await write(key, result.token);
    setSession(result);
  }

  async function signOut() {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
    }
    await remove(key);
    setSession(null);
  }

  function retryRestore() {
    setRestoreError('');
    setRevision((value) => value + 1);
  }

  async function useAnotherAccount() {
    await remove(key);
    setRestoreError('');
    setSession(null);
  }

  return { session, restoreError, retryRestore, useAnotherAccount, signIn, signOut, api };
}

export function useRemote<T>(api: Api, path: string | null, revision = 0) {
  const [result, setResult] = useState<{ api: Api; path: string; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    let current = true;
    api<T>(path).then(
      (data) => { if (current) setResult({ api, path, revision, data }); },
      (error: Error) => { if (current) setResult({ api, path, revision, error: error.message }); },
    );
    return () => { current = false; };
  }, [api, path, revision]);

  if (!path || result?.api !== api || result.path !== path || result.revision !== revision) {
    return { data: undefined, error: undefined, pending: Boolean(path) };
  }
  return { ...result, pending: false };
}

export function useAction() {
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<unknown>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Try again.');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run, clear: () => setError('') };
}

export const palette = {
  page: '#f7f6ef', white: '#ffffff', ink: '#162b21', muted: '#53645a', green: '#234c36',
  pale: '#e5eed9', border: '#dce2d6', red: '#8a332c', redPale: '#faece6',
};

export function Shell({ children, maxWidth = 880 }: { children: ReactNode; maxWidth?: number }) {
  const { width } = useWindowDimensions();
  return <SafeAreaProvider>
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="dark-content" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.page, { maxWidth, paddingHorizontal: width >= 760 ? 32 : 16 }]}>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </SafeAreaProvider>;
}

export function Heading({ title, eyebrow }: { title: string; eyebrow?: string }) {
  return <View style={styles.headingBlock}>
    {eyebrow && <Text style={styles.eyebrow}>{eyebrow}</Text>}
    <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
  </View>;
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

export function Label({ children }: { children: ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function TextLine({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return <Text style={muted ? styles.muted : styles.body}>{children}</Text>;
}

export function Row({ children }: { children: ReactNode }) {
  return <View style={styles.row}>{children}</View>;
}

export function Button({ label, onPress, disabled, secondary, selected, accessibilityLabel }: {
  label: string; onPress: () => void; disabled?: boolean; secondary?: boolean; selected?: boolean; accessibilityLabel?: string;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    accessibilityState={{ disabled: Boolean(disabled), selected }} onPress={onPress} disabled={disabled}
    style={({ pressed }) => [styles.button, secondary && styles.secondary, selected && styles.selected,
      (pressed || disabled) && styles.dimmed]}>
    <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{label}</Text>
  </Pressable>;
}

export function Field({ label, hideLabel, ...props }: TextInputProps & { label: string; hideLabel?: boolean }) {
  return <View style={styles.field}>
    {!hideLabel && <Text style={styles.fieldLabel}>{label}</Text>}
    <TextInput accessibilityLabel={label} placeholderTextColor={palette.muted}
      style={[styles.input, props.multiline && styles.multiline]} {...props} />
  </View>;
}

export function Feedback({ error, pending, refresh }: { error?: string; pending?: boolean; refresh?: () => void }) {
  if (pending) return <Text accessibilityRole="progressbar" style={styles.muted}>Loading…</Text>;
  if (!error) return null;
  return <View style={styles.errorBox}>
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.errorText}>{error}</Text>
    {refresh && <Button label="Try again" onPress={refresh} secondary />}
  </View>;
}

export function Pager<T>({ data, page, move }: { data?: Page<T>; page: number; move: (page: number) => void }) {
  if (!data || (page === 1 && !data.hasMore)) return null;
  return <Row>
    <Button label="Previous" onPress={() => move(page - 1)} disabled={page === 1} secondary />
    <TextLine muted>Page {page}</TextLine>
    <Button label="Next" onPress={() => move(page + 1)} disabled={!data.hasMore} secondary />
  </Row>;
}

// Metro resolves bundled images from static require calls.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const signInPhoto = require('../../shared/assets/market-hero.jpg') as ImageSourcePropType;

export function SignIn({ signIn, loginLabel = 'Sign in', register, portal = 'customer', fullPage, restoreError, retryRestore, useAnotherAccount }: {
  signIn: (email: string, password: string) => Promise<void>;
  loginLabel?: string;
  register?: boolean;
  portal?: MobileRole;
  fullPage?: boolean;
  restoreError?: string;
  retryRestore?: () => void;
  useAnotherAccount?: () => Promise<void>;
}) {
  const [create, setCreate] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const action = useAction();
  const { width } = useWindowDimensions();
  const split = fullPage && width >= 760;
  const rider = portal === 'rider';
  if (restoreError) {
    return <Card><Feedback error={restoreError} refresh={retryRestore} />
      {useAnotherAccount && <Button label="Use another account" secondary onPress={() => { void action.run(useAnotherAccount); }} />}
      <Feedback error={action.error} />
    </Card>;
  }

  return <View style={[styles.signInLayout, split && styles.signInSplit, rider && styles.riderSignIn]}>
    <View style={[styles.signInArt, split && styles.signInArtSplit, rider && styles.riderSignInArt]}>
      <Image source={signInPhoto} resizeMode="cover" accessible={false}
        style={[styles.signInImage, rider && styles.riderSignInImage]} />
      <View style={styles.signInCaption}><Text style={styles.signInCaptionText}>{rider ? 'Rider access' : 'Shop from your account'}</Text></View>
    </View>
    <View style={[styles.signInForm, split && styles.signInFormSplit]}>
    <Text accessibilityRole="header" style={styles.signInTitle}>{create ? 'Create an account' : loginLabel}</Text>
    {create && <Field label="Name" value={name} onChangeText={setName} maxLength={100} autoComplete="name" />}
    <Field label="Email address" value={email} onChangeText={setEmail} keyboardType="email-address"
      autoCapitalize="none" autoComplete="email" maxLength={254} />
    <Field label="Password" value={password} onChangeText={setPassword}
      autoComplete={create ? 'new-password' : 'current-password'} secureTextEntry maxLength={128} />
    {create && <TextLine muted>Use at least 12 characters.</TextLine>}
    <Feedback error={action.error} />
    <Button label={action.busy ? 'Please wait…' : create ? 'Create account' : loginLabel}
      disabled={!email.trim() || !password || (create && (!name.trim() || password.length < 12)) || action.busy}
      onPress={() => { void action.run(async () => {
        if (create) await publicApi('/auth/register', { method: 'POST', body: { name, email, password } });
        await signIn(email, password);
      }); }} />
    {register && <Button label={create ? 'I have an account' : 'Create a customer account'} secondary disabled={action.busy}
      onPress={() => { setCreate(!create); action.clear(); }} />}
    </View>
  </View>;
}

export function Status({ status }: { status: OrderStatus }) {
  const failed = status === 'delivery_failed' || status === 'cancelled';
  return <Text style={[styles.status, failed && styles.statusError]}>{statusLabels[status]}</Text>;
}

export function OrderInfo({ order, contact }: { order: Order; contact?: boolean }) {
  return <>
    <Row><Status status={order.status} /><Label>{formatLkr(order.totalMinor)}</Label></Row>
    <View style={styles.orderAddress}>
      <Label>{order.location.name}</Label>
      {order.pickupAddress && <TextLine muted>Pickup · {order.pickupAddress}</TextLine>}
      {contact && order.deliveryAddress && <TextLine>Delivery · {order.deliveryAddress}</TextLine>}
      {contact && order.contactPhone && <TextLine>Contact · {order.contactPhone}</TextLine>}
      <TextLine muted>{order.deliveryArea} · Cash {order.cashStatus}</TextLine>
    </View>
    <View style={styles.orderItems}>
      {order.items.map((line) => <TextLine key={line.productId}>{line.quantity} × {line.name} · {line.unit}</TextLine>)}
      <TextLine muted>Delivery fee · {formatLkr(order.feeMinor)}</TextLine>
    </View>
  </>;
}

const styles = StyleSheet.create({
  signInLayout: {
    width: '100%', overflow: 'hidden', borderRadius: 24, backgroundColor: '#fff9ee', borderWidth: 1, borderColor: '#e8dcc6',
  },
  signInSplit: { flexDirection: 'row', minHeight: 410 },
  signInArt: { height: 148, backgroundColor: '#efac58', overflow: 'hidden' },
  signInArtSplit: { width: '46%', height: 'auto', minHeight: 410 },
  riderSignIn: { backgroundColor: '#f1f7f3', borderColor: '#cfded5' },
  riderSignInArt: { backgroundColor: '#265349' },
  signInImage: { width: '100%', height: '100%', position: 'absolute' },
  riderSignInImage: { width: '148%', left: '-34%', opacity: 0.82 },
  signInCaption: { position: 'absolute', bottom: 12, left: 12, borderRadius: 16, backgroundColor: '#203d2d', paddingHorizontal: 12, paddingVertical: 6 },
  signInCaptionText: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
  signInForm: { padding: 22, gap: 14, justifyContent: 'center' },
  signInFormSplit: { flex: 1, padding: 34 },
  signInTitle: { color: palette.ink, fontSize: 32, letterSpacing: -1, fontWeight: '800' },
  safe: { flex: 1, backgroundColor: palette.page },
  flex: { flex: 1 },
  page: { flexGrow: 1, alignSelf: 'center', width: '100%', paddingVertical: 22, gap: 18 },
  headingBlock: { paddingVertical: 8, gap: 6 },
  eyebrow: { color: palette.green, fontSize: 11, fontWeight: '800', letterSpacing: 1.35, textTransform: 'uppercase' },
  heading: { color: palette.ink, fontSize: 37, fontWeight: '800', letterSpacing: -1.7 },
  title: { color: palette.ink, fontSize: 17, fontWeight: '700' },
  body: { color: palette.ink, fontSize: 15, lineHeight: 21 },
  muted: { color: palette.muted, fontSize: 14, lineHeight: 20 },
  card: { padding: 19, gap: 12, backgroundColor: palette.white, borderWidth: 1, borderColor: palette.border, borderRadius: 19 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  button: {
    alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingVertical: 9, paddingHorizontal: 15,
    backgroundColor: palette.green, borderWidth: 1, borderColor: palette.green, borderRadius: 22,
  },
  secondary: { backgroundColor: palette.white, borderColor: palette.border },
  selected: { backgroundColor: palette.pale, borderColor: '#a4b698' },
  buttonText: { color: palette.white, fontSize: 14, fontWeight: '700', textAlign: 'center' },
  secondaryText: { color: palette.green },
  dimmed: { opacity: 0.6 },
  field: { gap: 4 },
  fieldLabel: { color: palette.ink, fontSize: 14, fontWeight: '600' },
  input: {
    minHeight: 46, borderWidth: 1, borderColor: '#b3c2b5', backgroundColor: palette.white,
    color: palette.ink, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 13, fontSize: 16,
  },
  multiline: { minHeight: 76, textAlignVertical: 'top' },
  errorBox: { backgroundColor: palette.redPale, borderRadius: 8, padding: 9, gap: 8 },
  errorText: { color: palette.red, fontSize: 14, lineHeight: 20 },
  status: { color: palette.green, backgroundColor: palette.pale, borderRadius: 12, paddingVertical: 4, paddingHorizontal: 8, fontWeight: '700' },
  statusError: { color: palette.red, backgroundColor: palette.redPale },
  orderAddress: { gap: 5, borderLeftWidth: 3, borderLeftColor: '#9cb690', backgroundColor: '#f3f6ee', borderRadius: 9, padding: 12 },
  orderItems: { gap: 5 },
});
