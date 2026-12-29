import { useEffect, useState, type FormEvent } from 'react';
import { createApi, formatLkr } from '@grocery/shared';
import './promotions.css';

const api = createApi();
type Product = {location_id:string; product_id:string; name:string; shop:string; unit:string; price_minor:number};
type Offer = {
  banner?: string;
  id:string; title:string; product:string; shop:string; location_id:string; product_id:string;
  kind:string; amount:number; description:string; original_minor:number; low_minor:number; current:number;
  priceMinor:number; minimum_minor:number; quantity_limit:number; customer_limit:number; code?:string;
  starts_at:string; ends_at:string; displayStatus:string; status:string; reason?:string;
  saved?:string; used?:string; orders?:string; featured:boolean;
};
type Data = {items:Offer[]; products:Product[]};
type Send = (path:string,body:object,message:string)=>Promise<void>;

function localDate(value:string|number) {
  const date=new Date(value);
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}

function Editor({products,offer,busy,send,cancel}:{
  products:Product[]; offer?:Offer; busy:boolean; send:Send; cancel:()=>void;
}) {
  const [kind,setKind]=useState(offer?.kind ?? 'percent');
  const [banner,preview]=useState('');
  const [reading,setReading]=useState(false);
  const [amount,setAmount]=useState(offer ? offer.amount/(offer.kind==='fixed'?100:1) : 10);
  const [selected,setSelected]=useState(offer ? offer.location_id+offer.product_id :
    products[0] ? products[0].location_id+products[0].product_id : '');
  const item=products.find(p=>p.location_id+p.product_id===selected);
  const price=item?.price_minor ?? 0;
  const discount=kind==='percent' ? Math.round(price*amount/100) : kind==='fixed' ?
    Math.round(amount*100) : kind==='bogo' ? price/2 : 0;
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!item || reading) return;
    const fields=new FormData(event.currentTarget);
    const draft=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='draft';
    const code=String(fields.get('code')).trim();
    void send('/shop/offers',{
      locationId:item.location_id, productId:item.product_id, previousId:offer?.id,
      banner:banner.split(',')[1],
      title:fields.get('title'),kind,amount:kind==='percent'?amount:kind==='fixed'?discount:0,
      minimumMinor:Math.round(Number(fields.get('minimum'))*100), code:code || undefined, draft,
      quantityLimit:Number(fields.get('limit')), customerLimit:Number(fields.get('customer')),
      startsAt:new Date(String(fields.get('start'))).toISOString(),
      endsAt:new Date(String(fields.get('end'))).toISOString(),
    },draft?'Draft saved.':'Submitted for admin review.');
  }

  return <form className="promo-editor" onSubmit={submit}>
    <h3>{offer?'Revise offer':'Create an offer'}</h3>
    {offer?.status==='approved' && <p>Submitting a revision removes this offer from sale until an admin approves the new terms.</p>}
    <div className="promo-fields">
      <label>Shop and product<select required disabled={!!offer} value={selected} onChange={e=>setSelected(e.target.value)}>
        {products.map(p=><option key={p.location_id+p.product_id} value={p.location_id+p.product_id}>
          {p.shop} · {p.name} ({p.unit})</option>)}
      </select></label>
      <label>Offer name<input name="title" required minLength={3} maxLength={100} defaultValue={offer?.title}/></label>
      <label>New banner · optional, up to 2 MB, saved within 200 KB
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={reading} onChange={e=>{
          const file=e.target.files?.[0];
          preview('');
          e.target.setCustomValidity(file && file.size>2000000?'Choose an image up to 2 MB.':'');
          if(!file||file.size>2000000)return;
          const reader=new FileReader();
          setReading(true);
          reader.onload=()=>preview(String(reader.result));
          reader.onloadend=()=>setReading(false);
          reader.readAsDataURL(file);
        }}/></label>
      {banner && <img alt="New offer banner" style={{width:'100%'}} src={banner}/>}
      <label>Discount type<select value={kind} onChange={e=>setKind(e.target.value)}>
        <option value="percent">Percentage</option><option value="fixed">Fixed amount per unit</option>
        <option value="bogo">Buy one, get one free</option><option value="delivery">Free delivery</option>
      </select></label>
      {(kind==='percent'||kind==='fixed') && <label>{kind==='percent'?'Percent off':'Amount off (LKR)'}
        <input type="number" min={kind==='percent'?1:0.01} step={kind==='percent'?1:0.01}
          max={kind==='percent'?99:(price-1)/100} required value={amount||''} onChange={e=>setAmount(Number(e.target.value))}/>
      </label>}
      <label>Start time<input type="datetime-local" name="start" required defaultValue={localDate(offer?.starts_at??Date.now())}/></label>
      <label>End time<input type="datetime-local" name="end" required defaultValue={localDate(offer?.ends_at??Date.now()+86400000)}/></label>
      <label>Total units<input type="number" name="limit" min={1} max={1000000} required defaultValue={offer?.quantity_limit??50}/></label>
      <label>Units per customer<input type="number" min={kind==='bogo'?2:1} max={1000000} name="customer" required defaultValue={offer?.customer_limit??2}/></label>
      <label>Minimum basket (LKR)<input type="number" min="0" max="10000000" step="0.01" required name="minimum" defaultValue={(offer?.minimum_minor??0)/100}/></label>
      <label>Coupon code (optional)<input name="code" maxLength={32} pattern="[a-zA-Z0-9_\\-]+" defaultValue={offer?.code??''} placeholder="Automatic if blank"/></label>
    </div>
    <p className="promo-preview">{kind==='delivery'?'Free delivery · platform funded':
      'Shop funded · '+formatLkr(price)+' → '+formatLkr(price-discount)+' per unit'}
      {kind==='bogo' && ' · Complete pairs only'}</p>
    <div className="promo-actions">
      <button disabled={busy||!item}>Submit for approval</button>
      {(!offer||offer.status==='draft') && <button className="secondary" value="draft" disabled={busy||!item}>Save draft</button>}
      <button type="button" className="secondary" onClick={cancel}>Cancel</button>
    </div>
  </form>;
}

function Decision({offer,busy,send}:{offer:Offer;busy:boolean;send:Send}) {
  const pending=offer.status==='pending';
  function decide(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const action=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    if (!action) return;
    const fields=new FormData(event.currentTarget);
    void send('/admin/offers/'+offer.id,{action,reason:fields.get('reason'),featured:fields.has('featured')},'Decision saved and vendor notified.');
  }
  return <form onSubmit={decide}>
    <label>Reason shared with vendor<input name="reason" required maxLength={500}/></label>
    {pending && <label className="promo-feature"><input type="checkbox" name="featured"/> Feature on homepage</label>}
    <div className="promo-actions">{pending ? <>
      <button disabled={busy} value="approve">Approve</button>
      <button disabled={busy} className="secondary" value="changes">Request changes</button>
      <button disabled={busy} className="secondary danger" value="reject">Reject</button>
    </> : <button disabled={busy} className="secondary danger" value="suspend">Suspend</button>}</div>
  </form>;
}

export function Promotions({admin}:{admin:boolean}) {
  const [data,setData]=useState<Data>();
  const [editing,setEditing]=useState<Offer|'new'>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [filter,setFilter]=useState('all');
  useEffect(()=>{
    let current=true;
    void api<Data>(admin?'/admin/offers':'/shop/offers').then(result=>{
      if (current) setData(result);
    }).catch(e=>{if (current) setError(e.message);});
    return ()=>{current=false;};
  },[admin,refresh]);
  const send:Send=async(path,body,message)=>{
    setBusy(true);setError('');setNotice('');
    try {
      await api(path,{method:'POST',body});
      setNotice(message);setEditing(undefined);setRefresh(n=>n+1);
    } catch(e) {setError((e as Error).message);} finally {setBusy(false);}
  };
  const items=data?.items.filter(o=>filter==='all'||o.displayStatus===filter);
  return <section className="promotions" aria-label="Offers and promotions">
    <div className="promo-actions">
      <h2>Offers and promotions</h2>
      <button className="secondary" disabled={busy} onClick={()=>{setError('');setRefresh(n=>n+1);}}>Refresh</button>
      {!admin && !!data?.products.length && !editing && <button onClick={()=>setEditing('new')}>New offer</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!data && !error && <p>Loading offers…</p>}
    {!admin && data?.products.length===0 && <p>No approved products available to promote.</p>}
    {!admin && data && editing && <Editor key={editing==='new'?'new':editing.id} send={send}
      products={data.products} busy={busy} offer={editing==='new'?undefined:editing} cancel={()=>setEditing(undefined)}/>}
    <label>Show offers<select value={filter} onChange={e=>setFilter(e.target.value)}>
      <option value="all">All statuses</option>
      {['pending','active','scheduled','expired','sold out','price changed','draft','changes','rejected','suspended','replaced']
        .map(s=><option key={s} value={s}>{s}</option>)}
    </select></label>
    {items?.length===0 && <p>No matching offers.</p>}
    <div className="promo-grid">{items?.map(o=><article key={o.id}>
      <div className="promo-actions"><h3>{o.title}</h3><span>{o.displayStatus}</span></div>
      <p>{o.shop} · {o.product}</p>
      {o.banner && <img alt={o.title} style={{width:'100%'}} src={'/api/v1/'+(admin?'admin':'shop')+'/offers/'+o.id+'/banner'}/>}
      <strong>{o.description}</strong>
      <p>{formatLkr(o.original_minor)} → {formatLkr(o.priceMinor)} · {o.kind==='delivery'?'Platform pays delivery':'Shop funded'}</p>
      <p>{new Date(o.starts_at).toLocaleString()} – {new Date(o.ends_at).toLocaleString()}</p>
      <p>30-day low at submission {formatLkr(o.low_minor)} · Current {formatLkr(o.current)}</p>
      {o.original_minor>o.low_minor && o.kind!=='delivery' && <p role="alert">Price increase detected. Restore the 30-day low before resubmitting.</p>}
      <p>{o.used??0} / {o.quantity_limit} units · {o.orders??0} orders · {formatLkr(Number(o.saved??0))} saved</p>
      {o.reason && <p>Review · {o.reason}</p>}
      {admin && ['pending','approved'].includes(o.status) && <Decision key={o.status} offer={o} busy={busy} send={send}/>}
      {!admin && o.status!=='replaced' && <button disabled={busy||!!editing} className="secondary" onClick={()=>{
        setEditing(o); window.scrollTo({top:0,behavior:'smooth'});
      }}>Edit and resubmit</button>}
    </article>)}</div>
  </section>;
}
