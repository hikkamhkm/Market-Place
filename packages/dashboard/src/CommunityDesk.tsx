import { useEffect, useState, type FormEvent } from 'react';
import { createApi, formatLkr } from '@grocery/shared';
import './community.css';

const api=createApi();
type Entry={id:string;orderId:string;shop:string;createdAt:string};
type Report={
  metrics?:{
    orders:number;delivered:number;cancelled:number;sales:number;buyers:number;repeats:number;
    views:number;visitors:number;peak:number|null;
    daily:{day:string;sales:number;orders:number}[];
    items:{id:string;name:string;unit:string;units:number}[];
    offers:{id:string;title:string;uses:number;discount:number}[];
  };
  low:number;critical:number;
  alerts:{id:string;name:string;unit:string;available:number;level:string}[];
  complaints:(Entry & {category:string;description:string;status:string;hasEvidence:boolean;
    response?:string;resolution?:string})[];
  reviews:(Entry & {rating:number;quality:number;packaging:number;service:number;rider?:number;
    comment:string;reply?:string;hidden:boolean})[];
  hasMore:boolean;
};

function Sales({metrics:m}:{metrics:NonNullable<Report['metrics']>}) {
  const peak=Math.max(1,...m.daily.map(d=>d.sales));
  const numbers={
    'Product sales':formatLkr(m.sales),'Orders placed':m.orders,Delivered:m.delivered,
    'Average delivered order':m.delivered?formatLkr(Math.round(m.sales/m.delivered)):'—',
    Cancelled:m.cancelled,'Cancellation rate':m.orders?(100*m.cancelled/m.orders).toFixed(1)+'%':'—',
    'Unique buyers':m.buyers,'Repeat buyers':m.repeats,'Peak order hour':m.peak===null?'—':m.peak+':00',
    'Product views':m.views,Visitors:m.visitors
  };
  return <section>
    <h2>Sales and customers</h2>
    <p>By order date in Sri Lanka. Sales exclude deliveries in progress, returned goods and delivery fees.
      Views count once per signed-in customer, product and day.</p>
    <dl>{Object.entries(numbers).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {m.daily.map(d=><div className="community-bar" key={d.day}>
      <span>{d.day}</span><meter aria-label={'Sales on '+d.day} min={0} max={peak} value={d.sales}/>
      <span>{formatLkr(d.sales)} · {d.orders} orders</span>
    </div>)}
    <details><summary>Products by delivered units ({m.items.length})</summary>
      {m.items.map(i=><p key={i.id}>{i.name} · {i.unit} — {i.units} units</p>)}
    </details>
    <details><summary>Offers on delivered orders ({m.offers.length})</summary>
      {m.offers.map(o=><p key={o.id}>{o.title} · {o.uses} orders · {formatLkr(Number(o.discount))} discount at checkout</p>)}
    </details>
  </section>;
}

export function CommunityDesk({admin}:{admin:boolean}) {
  const [shops,setShops]=useState<{id:string;name:string}[]>();
  const [shop,choose]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    if(admin) return;
    let active=true;
    api<{shops:{id:string;name:string}[]}>('/vendors').then(result=>{
      if(active){setShops(result.shops);choose(result.shops[0]?.id??'');}
    },e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[admin]);
  return <div className="community-desk">
    {error && <p role="alert">{error}</p>}
    {shops?.length===0 && <p>Only shop owners can view these reports.</p>}
    {!!shops?.length && <label>Shop<select value={shop} onChange={e=>choose(e.target.value)}>
      {shops.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
    </select></label>}
    {(admin||shop) && <Desk key={admin?'admin':shop} admin={admin} shop={shop}/>}
  </div>;
}

function Desk({admin,shop}:{admin:boolean;shop:string}) {
  const path=admin?'/admin/community':'/vendors/community/'+shop;
  const [page,setPage]=useState(1);
  const [days,range]=useState('7');
  const [report,load]=useState<Report>();
  const [revision,reload]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,show]=useState('');
  const refresh=()=>reload(v=>v+1);
  useEffect(()=>{
    let active=true;
    load(undefined);setError('');
    api<Report>(path+'?days='+days+'&page='+page).then(result=>{if(active)load(result);},
      e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[path,days,page,revision]);

  async function submit(e:FormEvent<HTMLFormElement>,action:string,extra:object={}) {
    e.preventDefault();
    const fields=new FormData(e.currentTarget);
    const body=action==='thresholds'?{action,low:Number(fields.get('low')),critical:Number(fields.get('critical'))}
      :{...Object.fromEntries(fields),action,...extra};
    setBusy(true);setError('');show('');
    try {
      await api(path,{method:'POST',body});
      show('Saved successfully.');refresh();
    } catch(failure) {setError((failure as Error).message);}
    finally {setBusy(false);}
  }
  const reply=(action:string,id:string)=><form onSubmit={e=>submit(e,action,{id})}>
    <label>{action==='reply'?'Public shop reply':'Response to support and customer'}
      <input required name="text" maxLength={800}/></label><button disabled={busy}>Send response</button>
  </form>;
  return <>
    <div className="community-tools">
      {!admin && <label>Order dates<select value={days} onChange={e=>range(e.target.value)}>
        <option value="1">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option>
      </select></label>}
      <button disabled={busy} onClick={refresh}>Refresh</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!report && !error && <p>Loading…</p>}
    {report?.metrics && <>
      <Sales metrics={report.metrics}/>
      <section>
        <h2>Stock alerts ({report.alerts.length})</h2>
        <p>Available units exclude stock reserved for orders. Critical must be lower than low stock.</p>
        <form onSubmit={e=>submit(e,'thresholds')}>
          <label>Low at or below<input type="number" min={2} max={1000000} required name="low" defaultValue={report.low}/></label>
          <label>Critical at or below<input type="number" min={1} max={999999} required name="critical" defaultValue={report.critical}/></label>
          <button disabled={busy}>Save thresholds</button>
        </form>
        {report.alerts.map(a=><p key={a.id}><strong>{a.level}</strong> · {a.name} · {a.unit} · {a.available} available</p>)}
      </section>
    </>}
    {report && <>
      <section><h2>{admin?'Customer complaints':'Support requests'}</h2>
        {!report.complaints.length && <p>No cases on this page.</p>}
        {report.complaints.map(c=><article key={c.id}>
          <strong>{c.category} · {c.status}</strong>
          <p>{c.shop} · #{c.orderId.slice(0,8)} · {new Date(c.createdAt).toLocaleString()}</p>
          <p>{c.description}</p>
          {!!c.hasEvidence && admin && <a href={'/api/v1/admin/community/evidence/'+c.id} target="_blank" rel="noreferrer">View private photo</a>}
          {c.response && <p>Shop response · {c.response}</p>}
          {c.resolution && <p>Support · {c.resolution}</p>}
          {!admin && !c.response && reply('respond',c.id)}
          {admin && ['open','investigating'].includes(c.status) && <>
            <p>Decisions notify the customer. Process any refund or replacement separately.</p>
            <form onSubmit={e=>submit(e,'resolve',{id:c.id})}>
              <label>Decision<select name="status" required defaultValue=""><option disabled value="">Select decision</option>
                {c.status==='open' && <option value="investigating">Investigate and share with shop</option>}
                <option value="refund">Approve refund</option><option value="replacement">Approve replacement</option>
                <option value="rejected">Reject</option><option value="resolved">Resolve</option>
              </select></label>
              <label>Reason for customer<input name="reason" required maxLength={500}/></label>
              <button disabled={busy}>Record decision</button>
            </form>
          </>}
        </article>)}
      </section>
      <section><h2>Verified reviews</h2>
        {!report.reviews.length && <p>No reviews on this page.</p>}
        {report.reviews.map(r=><article key={r.id}>
          <strong>{r.shop} · {r.rating} / 5 {r.hidden?'· Hidden':''}</strong>
          <p>#{r.orderId.slice(0,8)} · Quality {r.quality} · Packaging {r.packaging} · Service {r.service}
            {admin && ' · Rider '+r.rider}</p>
          <p>{r.comment}</p>
          {r.reply && <p>Shop reply · {r.reply}</p>}
          {!admin && !r.reply && reply('reply',r.id)}
          {admin && <form onSubmit={e=>submit(e,'moderate',{id:r.id,hidden:!r.hidden})}>
            <label>Moderation reason<input required maxLength={500} name="reason"/></label>
            <button disabled={busy}>{r.hidden?'Restore review':'Hide review'}</button>
          </form>}
        </article>)}
      </section>
    </>}
    {(page>1||report?.hasMore) && <div className="community-tools">
      <button disabled={busy||page===1} onClick={()=>setPage(page-1)}>Previous</button>Page {page}
      <button disabled={busy||!report?.hasMore} onClick={()=>setPage(page+1)}>Next</button>
    </div>}
  </>;
}
