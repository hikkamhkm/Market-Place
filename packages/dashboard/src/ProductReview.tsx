import { useEffect, useState, type FormEvent } from 'react';
import { createApi, formatLkr } from '@grocery/shared';
import './ProductReview.css';

const api = createApi();
type Option = { id: string; name: string };
type Page<T> = { items: T[]; hasMore: boolean };
type Info = { name: string; unit: string; categoryId?: string; description?: string; aliases?: string };
type Review = Info & {
  id: string; locationId: string; productId: string; location: string; status: string; reason?: string;
  priceMinor: number; onHand: number; photoCount: number; category?: string; submittedAt: string;
  liveId?: string; liveName: string; liveUnit: string; liveCategory?: string;
  liveDescription?: string; liveAliases?: string; livePhotos: number;
};
const states = ['pending', 'approved', 'rejected', 'changes_requested', 'suspended', 'superseded'];
const label = (s: string) => s.replaceAll('_', ' ');
const message = (e: unknown) => e instanceof Error ? e.message : 'Unable to update products.';

function encode(file: File): Promise<string> {
  if (file.size > 2 * 1024 * 1024) throw new Error('Each photo must be 2 MB or smaller.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Could not read the selected photo.'));
    reader.readAsDataURL(file);
  });
}

function Upload({ locationId, edit, cancel, done }: {
  locationId: string; edit?: Info & { productId: string }; cancel: () => void; done: () => void;
}) {
  const [photos, setPhotos] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [categories, setCategories] = useState<Option[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void api<Page<Option>>('/categories').then(data => setCategories(data.items)).catch(e => setError(message(e)));
  }, []);
  useEffect(() => {
    const urls = photos.map(file => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [photos]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      if (!photos.length || photos.length > 2) throw new Error('Select one or two real product photos.');
      const body = {
        name: form.get('name'), unit: form.get('unit'), categoryId: form.get('category') || null,
        description: form.get('description'), aliases: form.get('aliases'),
        photos: await Promise.all(photos.map(encode)),
        ...(!edit && { priceMinor: Math.round(Number(form.get('price')) * 100), onHand: Number(form.get('stock')) }),
      };
      const path = '/api/v1/staff/locations/' + locationId + '/products' + (edit ? '/' + edit.productId + '/revisions' : '');
      const response = await fetch(path, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/vnd.marketplace.photos+json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000) });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        throw new Error(detail?.error?.message || 'Could not submit product photos.');
      }
      done();
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }

  return <form className="pr-card" onSubmit={send}>
    <h2>{edit ? 'Revise listing' : 'New product'}</h2>
    <p>Customers see changes only after approval. Update stock and price separately in Inventory.</p>
    <div className="pr-grid">
      <label>Product name<input required name="name" maxLength={160} defaultValue={edit?.name} /></label>
      <label>Unit or pack size<input required name="unit" maxLength={40} defaultValue={edit?.unit} placeholder="1 kg" /></label>
      {!edit && <>
        <label>Price (LKR)<input required type="number" name="price" min=".01" max="100000" step=".01" /></label>
        <label>Opening stock<input required type="number" name="stock" min="0" max="1000000" /></label>
      </>}
      <label>Category<select key={categories.length} name="category" defaultValue={edit?.categoryId ?? ''}>
        <option value="">Uncategorized</option>
        {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select></label>
      <label>Search names<input name="aliases" defaultValue={edit?.aliases} maxLength={500} placeholder="Rice, அரிசி, සහල්" /></label>
    </div>
    <label>Description<textarea name="description" rows={3} maxLength={1000} defaultValue={edit?.description} /></label>
    <label>Actual product photos (required)
      <input required type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={e => {
        const selected = Array.from(e.target.files ?? []);
        if (selected.length > 2 || selected.some(f => f.size > 2 * 1024 * 1024)) {
          e.target.value = ''; setPhotos([]); setError('Choose up to two photos of 2 MB each.'); return;
        }
        setPhotos(selected); setError('');
      }} />
    </label>
    <small>Upload 1–2 JPEG, PNG or WebP photos, at least 600 × 600 and up to 2 MB each. The first is the main photo. Each is saved as WebP up to 300 KB.</small>
    <div className="pr-line">{previews.map((src, i) => <img key={src} src={src} alt={i ? 'Second photo' : 'Main photo'} />)}
      {photos.length === 2 && <button type="button" className="secondary" onClick={() => setPhotos([...photos].reverse())}>Swap photos</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="pr-line"><button disabled={busy}>{busy ? 'Uploading…' : 'Submit for approval'}</button>
      <button type="button" className="secondary" disabled={busy} onClick={cancel}>Cancel</button></div>
  </form>;
}

function Photos({ id, count }: { id: string; count: number }) {
  return <div className="pr-line">{Array.from({ length: count }, (_, i) => {
    const path = '/api/v1/catalog-review/' + id + '/photos/' + (i + 1);
    return <a href={path} key={path} target="_blank" rel="noreferrer">
      <img loading="lazy" src={path} alt={i ? 'Secondary product photo' : 'Main product photo'} />
    </a>;
  })}</div>;
}

function Decision({ item, done }: { item: Review; done: (message: string) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function decide(status: string) {
    if (status !== 'approved' && !reason.trim()) { setError('Add a reason for the shop owner.'); return; }
    setBusy(true);
    try {
      await api('/catalog-review/' + item.id + '/decision', { method: 'POST', body: { status, reason } });
      done(item.name + ' · ' + label(status));
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <>
    {item.status === 'pending' && <small>Check that the photos are genuine, clear and match the listing, including its size and description.</small>}
    <label>Review note<input maxLength={500} value={reason} onChange={e => setReason(e.target.value)}
      placeholder="Required unless approving" /></label>
    {error && <p role="alert">{error}</p>}
    <div className="pr-line">
      {item.status === 'pending' ? <>
        <button disabled={busy} onClick={() => void decide('approved')}>Approve and publish</button>
        <button disabled={busy} className="secondary" onClick={() => void decide('changes_requested')}>Request changes</button>
        <button disabled={busy} className="secondary" onClick={() => void decide('rejected')}>Reject</button>
      </> : <button disabled={busy} className="secondary" onClick={() => void decide('suspended')}>Suspend listing</button>}
    </div>
  </>;
}

function Pages({ page, more, change }: { page: number; more?: boolean; change: (n: number) => void }) {
  if (page === 1 && !more) return null;
  return <div className="pr-line">
    <button className="secondary" disabled={page === 1} onClick={() => change(page - 1)}>Previous</button>
    Page {page}
    <button className="secondary" disabled={!more} onClick={() => change(page + 1)}>Next</button>
  </div>;
}

export function ProductReview({ admin }: { admin: boolean }) {
  const [locations, setLocations] = useState<Option[]>([]);
  const [location, setLocation] = useState('');
  const [editing, setEditing] = useState<null | 'new' | (Info & { productId: string })>(null);
  const [inventory, setInventory] = useState<Page<Option & Info>>();
  const [stockPage, setStockPage] = useState(1);
  const [items, setItems] = useState<Page<Review>>();
  const [status, setStatus] = useState(admin ? 'pending' : '');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    async function loadLocations() {
      const rows: Option[] = [];
      for (let i = 1; active; i++) {
        const result = await api<Page<Option>>('/catalog-review/locations?page=' + i + '&limit=50');
        rows.push(...result.items);
        if (!result.hasMore) break;
      }
      if (active) { setLocations(rows); setLocation(rows[0]?.id ?? ''); }
    }
    void loadLocations().catch(e => setError(message(e)));
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!location) return;
    let active = true;
    setInventory(undefined);
    void api<Page<Option & Info>>('/staff/locations/' + location + '/products?limit=25&page=' + stockPage)
      .then(data => { if (active) setInventory(data); }).catch(e => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, [location, stockPage, refresh]);
  useEffect(() => {
    if (!admin && !location) return;
    let active = true;
    setItems(undefined);
    const query = new URLSearchParams({ page: String(page), limit: '10' });
    if (!admin) query.set('locationId', location);
    if (status) query.set('status', status);
    void api<Page<Review>>('/catalog-review?' + query)
      .then(data => { if (active) setItems(data); }).catch(e => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, [admin, location, page, status, refresh]);

  function reload(text: string) {
    setError(''); setNotice(text); setPage(1); setRefresh(n => n + 1);
  }
  return <section className="product-review">
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!admin && !location && <p>Only active shop owners can submit products.</p>}
    {location && !editing && <div className="pr-card">
      <h2>{admin ? 'Warehouse products' : 'Shop products'}</h2>
      <div className="pr-line">
        <label>Location<select value={location} onChange={e => {
          setLocation(e.target.value); setStockPage(1); setPage(1); setNotice('');
        }}>{locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <button onClick={() => { setEditing('new'); setNotice(''); }}>New product</button>
        {!!inventory?.items.length && <label>Edit product or photos<select value="" onChange={e => {
          const row = inventory.items.find(p => p.id === e.target.value);
          if (row) { setEditing({ ...row, productId: row.id }); setNotice(''); }
        }}><option value="">Select product</option>
          {inventory.items.map(p => <option key={p.id} value={p.id}>{p.name} · {p.unit}</option>)}
        </select></label>}
      </div>
      <Pages page={stockPage} more={inventory?.hasMore} change={setStockPage} />
    </div>}
    {editing && <Upload locationId={location} edit={editing === 'new' ? undefined : editing}
      cancel={() => setEditing(null)} done={() => {
        setEditing(null); setStatus('pending'); reload('Product sent for review.');
      }} />}
    {(admin || location) && !editing && <>
      <div className="pr-line">
        <h2>{admin ? 'All product reviews' : 'Submission history'}</h2>
        <select aria-label="Review status" value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All decisions</option>{states.map(s => <option key={s} value={s}>{label(s)}</option>)}
        </select>
        <button className="secondary" onClick={() => reload('')}>Refresh</button>
      </div>
      {!items && !error && <p>Loading reviews…</p>}
      {items?.items.length === 0 && <p>No matching reviews.</p>}
      {items?.items.map(row => <article key={row.id} className="pr-card">
        <div className="pr-line"><strong>{row.location}</strong><span>{label(row.status)}</span>
          <small>{new Date(row.submittedAt).toLocaleString()}</small></div>
        <div className="pr-grid">
          {row.status === 'pending' && row.liveId && <div>
            <small>Previously approved</small>
            <Photos id={row.liveId} count={row.livePhotos} />
            <strong>{row.liveName} · {row.liveUnit}</strong>
            <p>{row.liveCategory} {row.liveAliases}</p><p>{row.liveDescription}</p>
          </div>}
          <div>
            <small>Submitted version</small>
            <Photos id={row.id} count={row.photoCount} />
            <strong>{row.name} · {row.unit}</strong>
            <p>{row.category} {row.aliases}</p><p>{row.description}</p>
          </div>
        </div>
        <small>Current price {formatLkr(row.priceMinor)} · {row.onHand} in stock</small>
        {row.reason && <p>Review note — {row.reason}</p>}
        {admin && ['pending', 'approved'].includes(row.status) && <Decision item={row} done={reload} />}
        {row.locationId === location && ['changes_requested', 'rejected', 'suspended'].includes(row.status) &&
          <button className="secondary" onClick={() => { setEditing(row); setNotice(''); }}>Correct and resubmit</button>}
      </article>)}
      <Pages page={page} more={items?.hasMore} change={setPage} />
    </>}
  </section>;
}
