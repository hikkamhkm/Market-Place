import { AccountOptions, DocumentFields, Review, applicationBody } from './Applications';
import { VendorAccounts } from './VendorAccounts';
import { Branding } from './Branding';
import { ProductReview } from './ProductReview';
import { Promotions } from './Promotions';
import { DispatchSupport } from './DispatchSupport';
import { CommunityDesk } from './CommunityDesk';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ApiError, createApi, formatLkr, orderStatuses, statusLabels,
  type Area, type Order, type OrderSummary, type Page,
  type Rider, type StaffLocation, type StockItem, type User,
} from '@grocery/shared';
import './dashboard.css';

type StaffRole = 'admin' | 'shop';
type Tab = 'orders' | 'inventory' | 'shops' | 'areas' | 'controls' | 'accounts'
  | 'branding' | 'photos' | 'offers' | 'tracking' | 'community' | 'approvals';
const api = createApi();

const portals = {
  admin: { title: 'Admin Dashboard', path: '/admin/', description: 'Manage warehouse inventory, pack orders, and assign deliveries.' },
  shop: { title: 'Shop Owner Dashboard', path: '/shop/', description: 'Manage your shop’s products and prepare orders for pickup.' },
} satisfies Record<StaffRole, { title: string; path: string; description: string }>;

function PortalLinks({ role }: { role: StaffRole }) {
  return <nav className="portal-links" aria-label="Staff dashboards">
    {Object.entries(portals).map(([key, portal]) => <a key={key} href={portal.path}
      aria-current={role === key ? 'page' : undefined}>{portal.title}</a>)}
  </nav>;
}

const tabs: { id: Tab; label: string }[] = [
  { id: 'orders', label: 'Orders' },
  { id: 'approvals', label: 'Approval center' },
  { id: 'tracking', label: 'Delivery support' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'photos', label: 'Product listings' },
  { id: 'offers', label: 'Offers' },
  { id: 'branding', label: 'Shop branding' },
  { id: 'community', label: 'Reviews & insights' },
  { id: 'shops', label: 'Partner shops' },
  { id: 'areas', label: 'Delivery areas' },
  { id: 'controls', label: 'Admin controls' },
  { id: 'accounts', label: 'Vendor accounts' },
];

const sectionDescriptions: Record<Tab, string> = {
  approvals:'Open a queue to review requests and record your decision.',
  branding:'Preview shop identity, opening hours and delivery coverage.',
  photos:'Manage product details, photos and publishing approval.',
  offers:'Review discounts, price history and upcoming promotions.',
  tracking:'Follow pickup and delivery progress.',
  community:'Review customer feedback, complaints and shop activity.',
  accounts:'Manage shop details, staff, commission and payouts.',
  orders: 'Review orders and move them through packing and pickup.',
  inventory: 'Review availability, update prices, and adjust stock.',
  shops: 'Manage the partner shops customers can order from.',
  areas: 'Set delivery coverage and fees.',
  controls: 'Review audit events and handle operational issues.',
};

function cents(value: string) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error('Enter a rupee amount with up to two decimal places.');
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function useResource<T>(path: string | null, revision = 0) {
  const [result, setResult] = useState<{ path: string; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    let current = true;
    api<T>(path).then(
      (data) => { if (current) setResult({ path, revision, data }); },
      (failure: Error) => { if (current) setResult({ path, revision, error: failure.message }); },
    );
    return () => { current = false; };
  }, [path, revision]);

  if (!path || result?.path !== path || result.revision !== revision) {
    return { data: undefined, error: undefined, pending: Boolean(path) };
  }
  return { ...result, pending: false };
}

function useChange(after: () => void) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  async function change(operation: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await operation();
      setNotice(message);
      after();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The update failed.');
    } finally {
      setBusy(false);
    }
  }
  return { busy, notice, error, change };
}

function Feedback({ error, notice }: { error?: string; notice?: string }) {
  return error ? <p role="alert" className="notice error">{error}</p> : notice
    ? <p role="status" className="notice success">{notice}</p> : null;
}

function Loading({ pending, error }: { pending: boolean; error?: string }) {
  return pending ? <p className="muted" role="status">Loading…</p> : <Feedback error={error} />;
}

function Pagination<T>({ result, page, move }: { result?: Page<T>; page: number; move: (page: number) => void }) {
  if (!result || (!result.hasMore && page === 1)) return null;
  return <nav className="pagination" aria-label="List pages">
    <button className="secondary" disabled={page <= 1} onClick={() => move(page - 1)}>Previous</button>
    <span>Page {page}</span>
    <button className="secondary" disabled={!result.hasMore} onClick={() => move(page + 1)}>Next</button>
  </nav>;
}

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className="panel">
    <div className="panel-title"><h2>{title}</h2>{action}</div>
    {children}
  </section>;
}

function Login({ role, onSignIn }: { role: StaffRole; onSignIn: (user: User) => void }) {
  const [applying, setApplying] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      if (applying) {
        await api('/auth/shop-applications', { method: 'POST', body: {...applicationBody(data),name:data.get('name')} });
        setNotice('Application sent. You can log in once an admin approves your shop.');
        setApplying(false);
        return;
      }
      const response = await api<{ user: User }>('/auth/login', {
        method: 'POST', body: { email: data.get('email'), password: data.get('password'), client: 'web' },
      });
      if (response.user.role !== 'admin' && response.user.role !== 'shop') {
        await api('/auth/logout', { method: 'POST' });
        throw new Error('Use an admin or shop owner account to log in here.');
      }
      onSignIn(response.user);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return <div><form key={String(applying)} className="login-form panel" onSubmit={submit}>
      <div className="form-heading">
        <h2>{applying ? 'Create a shop owner account' : 'Log in'}</h2>
        {applying && <p>Submit your shop details for admin review.</p>}
      </div>
      <fieldset className="form-group">
      <legend>{applying ? 'Owner account' : 'Staff account'}</legend>
      {applying && <label>Owner name<input name="name" autoComplete="name" maxLength={100} required /></label>}
      <label>Email address<input name="email" type="email" autoComplete="username" required /></label>
      <label>Password{applying && <small>At least 12 characters</small>}
        <input name="password" type="password" autoComplete={applying ? 'new-password' : 'current-password'}
          minLength={applying ? 12 : undefined} maxLength={128} required />
      </label>
      </fieldset>
      {applying && <fieldset className="form-group">
        <legend>Shop details</legend>
        <label>Shop name<input name="shopName" autoComplete="organization" maxLength={120} required /></label>
        <label>Pickup address<input name="pickupAddress" autoComplete="street-address" maxLength={300} required /></label>
        <DocumentFields />
      </fieldset>}
      <Feedback error={error} notice={notice} />
      <button type="submit" disabled={busy}>{busy ? 'Please wait…' : applying ? 'Submit application' : 'Log in'}</button>
      {role === 'shop' && <button className="secondary" type="button" disabled={busy} onClick={() => {
        setError('');
        setNotice('');
        setApplying(!applying);
      }}>{applying ? 'Back to log in' : 'Create account'}</button>}
    </form>
    {role==='shop' && !applying && <AccountOptions />}</div>;
}

export function Dashboard({ role }: { role: StaffRole }) {
  const [user, setUser] = useState<User | null>();
  const scope = user?.scope ?? 'platform';
  const [requestedTab, setTab] = useState<Tab>('orders');
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const access:Record<string,string[]> = {vendor:['shops','branding','community'],catalog:['inventory','photos','offers'],
    delivery:['orders','areas','tracking'],audit:['controls'],
    shop:['orders','inventory','accounts','photos','branding','tracking','community','offers']};
  const permitted = access[role==='shop'?'shop':scope];
  const allowedTabs = tabs.filter(item=>!permitted || permitted.includes(item.id));
  const tab = allowedTabs.find(t=>t.id===requestedTab)?.id ?? allowedTabs[0]!.id;
  const pendingApplications = useResource<Page<ShopApplication>>(
    role === 'admin' && user?.role === 'admin' && scope==='platform' && tab === 'orders' ? '/admin/shop-applications?limit=1' : null,
  );
  const portal = portals[role];
  useEffect(() => {
    api<{ user: User }>('/auth/me').then(
      (result) => setUser(result.user),
      () => setUser(null),
    );
  }, []);

  async function signOut() {
    setSigningOut(true);
    setSignOutError('');
    try {
      await api('/auth/logout', { method: 'POST' });
      setUser(null);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) setUser(null);
      else setSignOutError(failure instanceof Error ? failure.message : 'Could not log out.');
    } finally {
      setSigningOut(false);
    }
  }

  if (user === undefined) return <main className="startup" role="status">Loading dashboard…</main>;
  const logout = <button className="secondary" type="button" disabled={signingOut}
    onClick={() => { void signOut(); }}>{signingOut ? 'Logging out…' : 'Log out'}</button>;
  if (user?.role !== role) {
    const ownPortal = user?.role === 'admin' || user?.role === 'shop' ? portals[user.role] : undefined;
    return <main className={`login-page login-${role}`}>
      <div className="login-intro">
        <span className="brand"><span className="brand-icon" aria-hidden="true">G</span> Grocery Marketplace</span>
        <h1>{portal.title}</h1>
        <p>{portal.description}</p>
        <PortalLinks role={role} />
        <div className="login-photo" aria-hidden="true" />
      </div>
      {user ? <section className="login-form panel">
        <h2>Logged in as {user.name}</h2>
        <p>This dashboard requires {role === 'admin' ? 'an admin' : 'a shop owner'} account.</p>
        {ownPortal && <a className="portal-link-primary" href={ownPortal.path}>Open {ownPortal.title}</a>}
        <Feedback error={signOutError} />
        {logout}
      </section> : <Login role={role} onSignIn={(signedIn) => {
        setTab('orders');
        setUser(signedIn);
      }} />}
    </main>;
  }


  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-icon" aria-hidden="true">E</span><span>Eastern Fresh<small>Grocery Marketplace</small></span></div>
      <nav className="section-nav" aria-label="Dashboard sections">
        {allowedTabs.map((item) => <button key={item.id} aria-current={tab === item.id ? 'page' : undefined}
          onClick={() => setTab(item.id)}>{item.label}</button>)}
      </nav>
      <div className="sidebar-footer">
        <PortalLinks role={role} />
        <div className="account">
          <span className="account-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
          <span className="account-name">{user.name}</span>{logout}
        </div>
      </div>
    </aside>
    <main className="workspace">
      <header className="page-heading">
        <p className="section-kicker">{portal.title}</p>
        <h1>{tab === 'orders' ? (role === 'admin' ? 'Dispatch' : 'Packing queue') : tabs.find((item) => item.id === tab)?.label}</h1>
        <p className="section-description">{sectionDescriptions[tab]}</p>
      </header>
      <Feedback error={signOutError} />
      <StaffInbox />
      {((role==='shop' && tab==='orders') || tab==='shops') && <Performance vendor={role==='shop'} />}
      {tab === 'orders' && !!pendingApplications.data?.items.length && <div className="notice success" role="status">
        <span>Shop applications are waiting for review. </span>
        <button className="secondary" onClick={() => setTab('shops')}>Review applications</button>
      </div>}
      {tab === 'orders' && <Orders role={role} />}
      {tab === 'approvals' && role==='admin' && <ApprovalCenter open={setTab}/>}
      {tab === 'tracking' && <DispatchSupport admin={role==='admin'}/>}
      {tab === 'branding' && <Branding admin={role==='admin'}/>}
      {tab === 'photos' && <ProductReview admin={role==='admin'}/>}
      {tab === 'offers' && <Promotions admin={role==='admin'}/>}
      {tab === 'community' && <CommunityDesk admin={role==='admin'}/>}
      {tab === 'accounts' && <VendorAccounts admin={role==='admin'} />}
      {tab === 'inventory' && <Inventory role={role} />}
      {role === 'admin' && tab === 'shops' && <Shops />}
      {role === 'admin' && tab === 'areas' && <Areas />}
      {role === 'admin' && tab === 'controls' && <AdminControls user={user} />}
    </main>
  </div>;
}

function ApprovalCenter({open}:{open:(tab:Tab)=>void}) {
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    const timer=setInterval(()=>refresh(value=>value+1),30000);
    return ()=>clearInterval(timer);
  },[]);
  const queues=useResource<Partial<Record<Tab,number>>>('/admin/approval-center',revision);
  const names:Partial<Record<Tab,string>>={tracking:'Delivery delays',shops:'Vendor applications',photos:'Product reviews',
    branding:'Branding and coverage',community:'New complaints',offers:'Promotions',accounts:'Payout requests'};
  return <><Loading {...queues}/><div className="approval-grid">
    {tabs.filter(t=>names[t.id]).sort((a,b)=>Number(b.id==='tracking')-Number(a.id==='tracking') ||
      (queues.data?.[b.id]??0)-(queues.data?.[a.id]??0)).map(t=>
        <button key={t.id} className="secondary" onClick={()=>open(t.id)}>{names[t.id]}
          <strong>{queues.data?.[t.id]??'…'}</strong>Review →</button>)}
  </div></>;
}

function StaffInbox(){
  const [items,setItems]=useState<{id:string;message:string;at:string}[]>([]);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    async function read(){
      try {
        const result=await api<{items:typeof items}>('/notifications');
        if(active){setItems(result.items);setFailed(false);}
      } catch {if(active)setFailed(true);}
      if(active)timer=setTimeout(()=>void read(),10000);
    }
    void read();
    return ()=>{active=false;clearTimeout(timer);};
  },[]);
  return <details className="staff-notices"><summary aria-live="polite">Notifications · {failed?'Refresh unavailable':items[0]?.message??'No updates'}</summary>
    {items.map(n=><p key={n.id}>{new Date(n.at).toLocaleString()} · {n.message}</p>)}</details>;
}

function Performance({vendor}:{vendor:boolean}) {
  const data = useResource<{items:{id:string;name:string;total:number;cancelled:number;delivered:number;returned:number}[]}>('/admin/performance');
  return <details><summary>{vendor?'Your shop':'Shop'} performance · 30 days</summary>
    <Loading {...data} />
    {data.data?.items.map(shop=>{
      const rate = Number(shop.total) ? 100*Number(shop.cancelled)/shop.total : 0;
      return <p key={shop.id}>{shop.name} · {shop.total||0} orders · {shop.delivered||0} delivered · {shop.returned||0} returned · {rate.toFixed(1)}% vendor cancellations {rate>=10?'· Review needed':rate>=5?'· Warning':''}</p>;
    })}
  </details>;
}

function AdminControls({user}:{user:User}) {
  const [filters,setFilters] = useState('');
  const [page,setPage] = useState(1);
  const platform = !user.scope || user.scope==='platform';
  const [revision, setRevision] = useState(0);
  const audit = useResource<Page<{ id: string; action: string; entityType: string; entityId: string; reason?: string; actorName: string; result:string; createdAt: string }>>('/admin/audit-events?page='+page+'&'+filters,revision);
  const issues = useResource<Page<{ id: string; title: string; description: string; status: string; entity_type: string; entity_id: string }>>(platform?'/admin/issues':null, revision);
  const admins = useResource<{items:User[]}>(platform?'/admin/permissions':null,revision);
  const change = useChange(() => setRevision((value) => value + 1));
  return <>
    {platform && <details><summary>Admin permissions</summary>
      <Loading {...admins} />
      {admins.data?.items.map(a=><label key={a.id}>{a.email}
        <select disabled={a.id===user.id || change.busy} value={a.scope??'platform'} onChange={event=>{
          const scope = event.target.value;
          const reason = window.prompt('Reason for changing permissions?');
          if(reason?.trim()) void change.change(()=>api('/admin/permissions/'+a.id,{method:'PATCH',body:{scope,reason}}),'Permissions changed.');
        }}>{['platform','vendor','catalog','delivery','audit'].map(name=><option key={name}>{name}</option>)}</select>
      </label>)}
    </details>}
    {!platform && <Feedback error={change.error} notice={change.notice} />}
    <div className={platform?'split':''}><Panel title="Audit trail">
    <form className="form-stack" onSubmit={event=>{
      event.preventDefault();
      const params = new URLSearchParams();
      new FormData(event.currentTarget).forEach((v,k)=>{if(String(v).trim()) params.set(k,String(v).trim());});
      setFilters(params.toString()); setPage(1);
    }}>
    {['action','actor_id','actor_scope','entity_type','entity_id','request_id','result','from','to'].map(k=>
      <label key={k}>{k.replaceAll('_',' ')}<input name={k} type={['from','to'].includes(k)?'date':'text'} /></label>)}
    <button>Filter events</button></form>
    <button disabled={change.busy} onClick={()=>void change.change(async()=>{
      const result = await api('/admin/audit-events?download=json&'+filters);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));
      link.download = 'audit.json'; link.click(); setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    },'Exported up to 1,000 matching events.')}>Download filtered JSON</button>
    <Pagination result={audit.data} page={page} move={setPage} />
    <Loading {...audit} /><ol>{audit.data?.items.map((event) => <li key={event.id}>{event.action} · {event.entityType} · {event.actorName} · {event.result} · {event.reason ?? 'No reason'} · {new Date(event.createdAt).toLocaleString()}</li>)}</ol></Panel>{platform && <Panel title="Issues"><Loading {...issues} /><form className="form-stack" onSubmit={(event) => { event.preventDefault(); const form=event.currentTarget; const data = new FormData(form); void change.change(async () => { await api('/admin/issues', { method: 'POST', body: { entityType: data.get('entityType'), entityId: data.get('entityId'), title: data.get('title'), description: data.get('description') } }); form.reset(); }, 'Issue created.'); }}><input name="entityType" placeholder="Entity type" required /><input name="entityId" placeholder="Entity UUID" required /><input name="title" placeholder="Issue title" required /><textarea name="description" placeholder="Issue description" required /><button disabled={change.busy}>Create issue</button></form><Feedback error={change.error} notice={change.notice} /><ul className="directory-list">{issues.data?.items.map((issue) => <li key={issue.id}><strong>{issue.title}</strong><small>{issue.status} · {issue.description}</small><select value={issue.status} onChange={(event) => { const status = event.target.value; const resolution = status === 'resolved' || status === 'closed' ? window.prompt('Resolution note?') ?? '' : undefined; void change.change(() => api(`/admin/issues/${issue.id}`, { method: 'PATCH', body: { status, resolution } }), 'Issue updated.'); }}><option value="open">Open</option><option value="in_progress">In progress</option><option value="resolved">Resolved</option><option value="closed">Closed</option></select></li>)}</ul></Panel>}</div></>;
}

function Orders({ role }: { role: StaffRole }) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState('');
  const refresh = () => setRevision((value) => value + 1);
  const result = useResource<Page<OrderSummary>>(`/orders?page=${page}${status ? `&status=${status}` : ''}`, revision);
  return <div className={selected ? 'split order-workspace has-selection' : 'order-workspace'}>
    <Panel title="Order queue" action={<button className="secondary" onClick={refresh}>Refresh</button>}>
      <label className="filter">Status<select value={status} onChange={(event) => {
        setStatus(event.target.value);
        setPage(1);
        setSelected('');
      }}>
        <option value="">All statuses</option>
        {orderStatuses.map((value) => <option key={value} value={value}>{statusLabels[value]}</option>)}
      </select></label>
      <Loading {...result} />
      {result.data?.items.length === 0 && <p className="empty">No orders in this queue.</p>}
      {!!result.data?.items.length && <div className="list-heading order-columns" aria-hidden="true">
        <span>Order</span><span>Pickup location</span><span>Status</span><span>Total</span>
      </div>}
      <div className="order-list">
        {result.data?.items.map((order) => <button className="order-row" type="button" key={order.id}
          aria-pressed={selected === order.id} onClick={() => setSelected(order.id)}>
          <span className="order-id">#{order.id.slice(0, 8)}</span>
          <span className="order-location"><strong>{order.location.name}</strong><small>{order.deliveryArea}</small></span>
          <span className={`status ${order.status}`}>{statusLabels[order.status]}</span>
          <span className="order-amount">{formatLkr(order.totalMinor)}</span>
        </button>)}
      </div>
      <Pagination result={result.data} page={page} move={(value) => { setPage(value); setSelected(''); }} />
    </Panel>
    {selected && <OrderDetail key={selected} id={selected} role={role} revision={revision} refresh={refresh} />}
  </div>;
}

function OrderDetail({ id, role, revision, refresh }: { id: string; role: StaffRole; revision: number; refresh: () => void }) {
  const { data, pending, error } = useResource<{ order: Order }>(`/orders/${id}`, revision);
  const [riderPage, setRiderPage] = useState(1);
  const [riderId, setRiderId] = useState('');
  const change = useChange(refresh);
  const keys = useRef(new Map<string, string>());
  const order = data?.order;
  const assignable = role === 'admin' && order && ['placed', 'packing', 'ready', 'delivery_failed'].includes(order.status);
  const riders = useResource<Page<Rider>>(assignable ? `/admin/riders?page=${riderPage}` : null);
  const canPack = order && order.location.kind === (role === 'admin' ? 'warehouse' : 'shop');
  const cancelable = order && (role==='admin' || order.canCancel) && ['placed', 'packing', 'ready'].includes(order.status);
  const action = (name: string, body: object, message: string) => change.change(async () => {
    const fingerprint = JSON.stringify([name, body]);
    const key = keys.current.get(fingerprint) ?? crypto.randomUUID();
    keys.current.set(fingerprint, key);
    try {
      await api(`/orders/${id}/${name}`, { method: 'POST', key, body });
      keys.current.delete(fingerprint);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status < 500) keys.current.delete(fingerprint);
      throw failure;
    }
  }, message);

  return <Panel title={`Order #${id.slice(0, 8)}`}>
    <Loading pending={pending} error={error} />
    <Feedback error={change.error} notice={change.notice} />
    {order && <>
      <div className="order-meta">
        <span className={`status ${order.status}`}>{statusLabels[order.status]}</span>
        <strong>{formatLkr(order.totalMinor)}</strong>
        <span className="muted">Cash {order.cashStatus}</span>
      </div>
      <dl className="facts">
        <dt>Pickup</dt><dd>{order.pickupAddress}</dd>
        <dt>Delivery area</dt><dd>{order.deliveryArea}</dd>
        {order.deliveryAddress && <><dt>Delivery address</dt><dd>{order.deliveryAddress}</dd></>}
        {order.contactPhone && <><dt>Contact phone</dt><dd>{order.contactPhone}</dd></>}
        {role === 'admin' && <><dt>Rider</dt><dd>{order.rider?.name ?? 'Unassigned'}</dd></>}
      </dl>
      <ul className="line-list">
        {order.items.map((item) => <li key={item.productId}><span>{item.quantity} × {item.name} <small>{item.unit}</small></span>
          <strong>{formatLkr(item.priceMinor * item.quantity)}</strong></li>)}
        <li><span>Delivery fee</span><strong>{formatLkr(order.feeMinor)}</strong></li>
      </ul>
      {assignable && <div className="assign">
        <label>Rider<select aria-label="Rider" value={riderId} onChange={(event) => setRiderId(event.target.value)}>
          <option value="">Select a rider</option>
          {riders.data?.items.map((rider) => <option key={rider.id} value={rider.id}>{rider.name}</option>)}
        </select></label>
        <button disabled={!riderId || change.busy} onClick={() => { const reason = window.prompt('Reason for assigning or reassigning this rider?'); if (reason?.trim()) void action('assignment', { riderId, reason }, 'Rider assigned.'); }}>
          Assign rider
        </button>
        <Loading {...riders} />
        <Pagination result={riders.data} page={riderPage} move={(page) => { setRiderPage(page); setRiderId(''); }} />
      </div>}
      <div className="actions">
        {canPack && order.status === 'placed' && <button disabled={change.busy}
          onClick={() => { void action('start-packing', {}, 'Packing started.'); }}>Start packing</button>}
        {canPack && order.status === 'packing' && <button disabled={change.busy}
          onClick={() => { void action('mark-ready', {}, 'Order is ready for pickup.'); }}>Mark ready</button>}
        {cancelable && <button className="secondary danger" disabled={change.busy} onClick={() => {
          if (window.confirm('Cancel this order and release its reserved stock?')) void action('cancel', {}, 'Order cancelled.');
        }}>Cancel order</button>}
        {role === 'admin' && order.status === 'delivery_failed' && <>
          <button disabled={change.busy || (order.deliveryAttempts?.length??0)>=2} onClick={() => { const reason = window.prompt('Reason for retrying this delivery?'); if (reason?.trim()) void action('retry-delivery', { reason }, 'Delivery reopened.'); }}>Retry delivery</button>
          <button className="secondary" disabled={change.busy} onClick={() => {
            if (!window.confirm('Have the items been physically returned?')) return;
            const restock = window.confirm('Are the returned items suitable for resale?');
            const reason = window.prompt('Reason for confirming this return?');
            if (reason?.trim()) void action('confirm-return', { restock, reason }, 'Return confirmed.');
          }}>Confirm return</button>
        </>}
      </div>
      {order.deliveryAttempts?.map(a=><section key={a.attemptNumber}>
        <strong>Attempt {a.attemptNumber} · {a.outcome} · {new Date(a.at).toLocaleString()}</strong>
        <p>{a.recipientName} {a.failureReason} {a.notes} {a.latitude} {a.longitude}</p>
        {[a.photoUrl,a.signatureUrl,...(a.attachments??[])].map((url,index)=>url?.startsWith('https://') &&
          <a key={index} href={url} target="_blank" rel="noreferrer">{['Photo','Signature'][index]??'Attachment'} </a>)}
        {a.items.map(i=><p key={i.productId}>{order.items.find(line=>line.productId===i.productId)?.name} · {i.delivered} delivered · {i.returned} returned</p>)}
      </section>)}
      {order.settlement && <p>Collected {formatLkr(order.settlement.collectedMinor)} · Deduction {formatLkr(order.settlement.creditMinor)} · {order.settlement.resolution} {order.settlement.replacementId}</p>}
      {role==='admin' && order.settlement?.resolution==='pending' && ['credit','replacement'].map(resolution=>
        <button key={resolution} disabled={change.busy} onClick={()=>{
          if(!window.confirm('Returned goods inspected and customer decision confirmed?')) return;
          const restock = window.confirm('Restock these items for resale?');
          const reason = window.prompt('Reason for '+resolution+'?');
          if(reason?.trim()) void action('settlement',{resolution,reason,restock},'Return settled.');
        }}>{resolution==='credit'?'Confirm cash deduction':'Create replacement (cash due, no new fee)'}</button>)}
      <details className="history"><summary>Order history</summary>
        <ol>{order.history.map((event, index) => <li key={`${event.at}-${index}`}>
          {event.action === 'assign' ? 'Rider assigned' : statusLabels[event.status]} · {new Date(event.at).toLocaleString()}
        </li>)}</ol>
      </details>
    </>}
  </Panel>;
}

function Inventory({ role }: { role: StaffRole }) {
  const [locPage, setLocPage] = useState(1);
  const [locId, setLocId] = useState('');
  const locations = useResource<Page<StaffLocation>>(`/staff/locations?page=${locPage}&kind=${role === 'admin' ? 'warehouse' : 'shop'}`);
  const choices = locations.data?.items.filter((location) => location.kind === (role === 'admin' ? 'warehouse' : 'shop'));
  const selected = choices?.find((location) => location.id === locId) ?? choices?.[0];
  return <>
    <div className="toolbar location-filter">
      <label>Fulfillment location<select value={selected?.id ?? ''} onChange={(event) => setLocId(event.target.value)}>
        <option value="" disabled>Select a location</option>
        {choices?.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
      </select></label>
      <Pagination result={locations.data} page={locPage} move={(page) => { setLocPage(page); setLocId(''); }} />
    </div>
    <Loading {...locations} />
    {selected ? <Stock key={selected.id} location={selected} /> : locations.data && <p className="empty">No inventory location is assigned.</p>}
  </>;
}

function Stock({ location }: { location: StaffLocation }) {
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const refresh = () => setRevision((value) => value + 1);
  const path = `/staff/locations/${location.id}/products`;
  const stock = useResource<Page<StockItem>>(`${path}?page=${page}&q=${encodeURIComponent(query)}`, revision);

  return <div className="split inventory-layout">
    <Panel title={location.name} action={<button className="secondary" onClick={refresh}>Refresh</button>}>
      <label className="filter">Find a product<input type="search" value={query}
        onChange={(event) => { setQuery(event.target.value); setPage(1); }} /></label>
      <Loading {...stock} />
      {stock.data?.items.length === 0 && <p className="empty">No matching products.</p>}
      {!!stock.data?.items.length && <div className="list-heading stock-heading" aria-hidden="true">
        <span>Product</span><span>Price</span><span>Stock</span>
      </div>}
      {stock.data?.items.map((item) => <StockRow key={item.id} item={item} path={path} refresh={refresh} />)}
      <Pagination result={stock.data} page={page} move={setPage} />
    </Panel>
    <Panel title="Product photos and approval"><p>Use Product listings to add a product or submit new photos. Prices and inventory can be updated here.</p></Panel>
  </div>;
}

function StockRow({ item, path, refresh }: { item: StockItem; path: string; refresh: () => void }) {
  const change = useChange(refresh);
  const [variantForm, setVariantForm] = useState(false);
  return <details className="stock-row">
    <summary className="stock-heading"><span><strong>{item.name}</strong><small>{item.unit}{item.active ? '' : ' · Inactive'}</small></span>
      <span className="stock-price">{formatLkr(item.priceMinor)}</span>
      <small>{item.available} available · {item.reserved} reserved</small></summary>
    <form className="inline-form stock-editor" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      void change.change(() => api(`${path}/${item.id}`, { method: 'PATCH',
        body: { priceMinor: cents(String(data.get('price'))), stockDelta: Number(data.get('delta')), active: data.has('active') },
      }), 'Product updated.');
    }}>
      <label>Price (LKR)<input type="number" name="price" step="0.01" min="0.01" max="100000" defaultValue={(item.priceMinor / 100).toFixed(2)} required /></label>
      <label>Stock adjustment<input type="number" name="delta" step="1" defaultValue={0} required /></label>
      <label className="check"><input type="checkbox" name="active" defaultChecked={item.active} /> Available in catalog</label>
      <button disabled={change.busy}>Save</button>
      <Feedback error={change.error} notice={change.notice} />
    </form>
    <div className="inline-form">
      <button type="button" className="secondary" onClick={() => setVariantForm((value) => !value)}>Add variant</button>
    </div>
    {variantForm && <form className="inline-form" onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); void change.change(async () => { await api(`${path}/${item.id}/variants`, { method: 'POST', body: { skuCode: data.get('skuCode'), name: data.get('name'), priceMinor: cents(String(data.get('price'))), onHand: Number(data.get('stock')) } }); setVariantForm(false); }, 'Variant added.'); }}>
      <input name="skuCode" placeholder="SKU" required /><input name="name" placeholder="Variant name" required /><input name="price" type="number" step="0.01" placeholder="Price" required /><input name="stock" type="number" min="0" placeholder="Stock" required /><button disabled={change.busy}>Save variant</button>
    </form>}
  </details>;
}

interface ShopApplication {
  id: string;
  name: string;
  email: string;
  shopName: string;
  pickupAddress: string;
}

function ShopApplications({ onReviewed }: { onReviewed: () => void }) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  const [status,setStatus]=useState('pending');
  const applications = useResource<Page<ShopApplication>>(`/admin/shop-applications?page=${page}&status=${status}`, revision);
  const [message,setMessage]=useState('');

  return <Panel title="Shop applications" action={<button className="secondary" onClick={refresh}>Refresh applications</button>}>
    <label>Application status<select value={status} onChange={e=>{setStatus(e.target.value);setPage(1);setMessage('');}}>
      <option>pending</option><option>approved</option><option>rejected</option></select></label>
    <Feedback notice={message} />
    <Loading {...applications} />
    {applications.data?.items.length === 0 && <p className="empty">No {status} applications on this page.</p>}
    <ul className="application-list">{applications.data?.items.map((application) => <li key={application.id} className="application-row">
      <div><strong>{application.shopName}</strong><small>{application.pickupAddress}</small></div>
      <div><span>{application.name}</span><small>{application.email}</small></div>
      <Review id={application.id} status={status} done={notice=>{setMessage(notice);setPage(1);refresh();onReviewed();}} />
    </li>)}</ul>
    <Pagination result={applications.data} page={page} move={setPage} />
  </Panel>;
}

function Shops() {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  const result = useResource<Page<StaffLocation>>(`/staff/locations?kind=shop&page=${page}`, revision);
  const change = useChange(refresh);
  return <div className="shop-workspace">
    <ShopApplications onReviewed={refresh} />
    <Categories />
    <div className="split">
    <Panel title="Shop directory" action={<button className="secondary" onClick={refresh}>Refresh</button>}>
      <Loading {...result} /><Feedback error={change.error} notice={change.notice} />
      {result.data?.items.length === 0 && <p className="empty">No partner shops yet.</p>}
      <ul className="directory-list">{result.data?.items.map((shop) => <li key={shop.id}>
        <span><strong>{shop.name}</strong><small>{shop.pickupAddress}</small></span>
        <span className={`status ${shop.active ? '' : 'cancelled'}`}>{shop.active ? 'Active' : 'Inactive'}</span>
        <button className="secondary" disabled={change.busy} aria-label={`${shop.active ? 'Suspend' : 'Reactivate'} ${shop.name}`}
          onClick={() => {
            if (shop.active) {
              const reason = window.prompt(`Suspension reason for ${shop.name}?`);
              if (!reason?.trim()) return;
              void change.change(() => api(`/admin/shops/${shop.id}/suspend`, { method: 'POST', body: { reason } }), 'Vendor suspended.');
            } else {
              void change.change(() => api(`/admin/shops/${shop.id}/reactivate`, { method: 'POST' }), 'Vendor reactivated.');
            }
          }}>{shop.active ? 'Suspend vendor' : 'Reactivate vendor'}</button>
      </li>)}</ul>
      <Pagination result={result.data} page={page} move={setPage} />
    </Panel>
    <Panel title="Add partner shop">
      <form className="form-stack" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void change.change(async () => {
          await api('/admin/shops', { method: 'POST', body: Object.fromEntries(data) });
          form.reset();
        }, 'Partner shop added.');
      }}>
        <label>Shop name<input name="name" maxLength={120} required /></label>
        <label>Pickup address<input name="pickupAddress" maxLength={300} required /></label>
        <label>Existing manager email<input name="shopEmail" type="email" required /></label>
        <button disabled={change.busy}>Add shop</button>
      </form>
    </Panel>
    </div>
  </div>;
}

function Categories() {
  const [revision, setRevision] = useState(0);
  const categories = useResource<{ items: { id: string; name: string; slug: string }[] }>('/categories', revision);
  const change = useChange(() => setRevision((value) => value + 1));
  return <Panel title="Categories">
    <Loading {...categories} />
    <ul className="directory-list">{categories.data?.items.map((category) => <li key={category.id}><span><strong>{category.name}</strong><small>{category.slug}</small></span></li>)}</ul>
    <form className="inline-form" onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); void change.change(async () => { await api('/admin/categories', { method: 'POST', body: { name: data.get('name'), slug: data.get('slug') } }); event.currentTarget.reset(); }, 'Category added.'); }}>
      <input name="name" placeholder="Category name" required /><input name="slug" placeholder="category-slug" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" required /><button disabled={change.busy}>Add category</button><Feedback error={change.error} notice={change.notice} />
    </form>
  </Panel>;
}

function Areas() {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  const result = useResource<Page<Area>>(`/admin/delivery-areas?page=${page}`, revision);
  const change = useChange(refresh);
  return <div className="split">
    <Panel title="Service areas" action={<button className="secondary" onClick={refresh}>Refresh</button>}>
      <Loading {...result} /><Feedback error={change.error} notice={change.notice} />
      {result.data?.items.length === 0 && <p className="empty">No delivery areas yet.</p>}
    {result.data?.items.map((area) => <form className="area-row" key={area.id} onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void change.change(() => api(`/admin/delivery-areas/${area.id}`, {
          method: 'PATCH', body: { feeMinor: cents(String(data.get('fee'))), active: data.has('active') },
        }), 'Area updated.');
      }}>
        <div className="area-identity"><strong>{area.name}</strong>
          <span className={`status ${area.active ? '' : 'cancelled'}`}>{area.active ? 'Active' : 'Inactive'}</span>
        </div>
        <label>Fee (LKR)<input type="number" name="fee" min="0" max="100000" step="0.01" defaultValue={(area.feeMinor / 100).toFixed(2)} required /></label>
        <label className="check"><input type="checkbox" name="active" defaultChecked={area.active} /> Active</label>
        <button disabled={change.busy}>Save</button>
      </form>)}
      <Pagination result={result.data} page={page} move={setPage} />
    </Panel>
    <Panel title="Add delivery area"><form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      void change.change(async () => {
        await api('/admin/delivery-areas', { method: 'POST', body: { name: data.get('name'), feeMinor: cents(String(data.get('fee'))) } });
        form.reset();
      }, 'Area added.');
    }}>
      <label>Area name<input name="name" maxLength={120} required /></label>
      <label>Fee (LKR)<input name="fee" type="number" min="0" max="100000" step="0.01" required /></label>
      <button disabled={change.busy}>Add area</button>
    </form></Panel>
  </div>;
}
