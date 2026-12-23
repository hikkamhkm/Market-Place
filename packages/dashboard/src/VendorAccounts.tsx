import { useEffect, useState, type ReactNode, type FormEvent } from 'react';
import { createApi, formatLkr } from '@grocery/shared';

const api = createApi();
type Member = {id:string; email:string; staff_role:string; can_inventory:boolean; can_pack:boolean};
type Shop = {id:string; name:string};
type Detail = {
  profile?:{legal_name:string; registration_ref:string; phone:string; district:string};
  members:Member[];
  invites:{id:string;email:string;status:string;expires_at:string}[];
  staffEvents:{id:string;name:string;action:string;member_id:string;invitation_id:string;created_at:string}[];
  rules:{id:string;kind:string;rate:number;reason:string;created_at:string}[];
  accounts:{id:string;holder:string;last_four:string;provider_ref?:string;verified_at?:string}[];
  earnings:{order_id:string;gross_minor:string;fee_minor:string|null;status?:string;resolution:string;earned_at:string}[];
  adjustments:{id:string;order_id:string;previous_minor:string|null;revised_minor:string;reason:string}[];
  outstanding:number;
  payouts:{id:string;amount_minor:string;status:string;account_id:string;period_start:string;period_end:string;payment_ref?:string}[];
  events:{id:string;payout_id:string;status:string;reason:string;created_at:string}[];
  items:{order_id:string;payout_id:string;amount_minor:string}[];
};

export function VendorAccounts({admin}:{admin:boolean}) {
  const [shops,setShops]=useState<Shop[]>();
  const [id,setId]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    void api<{shops:Shop[]}>('/vendors').then(result=>{
      setShops(result.shops); setId(result.shops[0]?.id??'');
    }).catch(e=>setError(e.message));
  },[]);
  return <>
    {error && <p role="alert">{error}</p>}
    {shops?.length===0 && <p>No owner accounts available. Staff access is managed by the shop owner.</p>}
    {!!shops?.length && <label>Shop<select value={id} onChange={e=>setId(e.target.value)}>
      {shops.map(shop=><option key={shop.id} value={shop.id}>{shop.name}</option>)}
    </select></label>}
    {id && <Account key={id} id={id} admin={admin} />}
  </>;
}

function Permissions({member}:{member?:Member}) {
  return <>
    <label>Role<select name="role" defaultValue={member?.staff_role??'employee'}>
      <option value="employee">Employee</option><option value="manager">Manager</option></select></label>
    <label><input type="checkbox" name="inventory" defaultChecked={!!member?.can_inventory} /> Manage stock, products and pricing</label>
    <label><input type="checkbox" name="pack" defaultChecked={!!member?.can_pack} /> Pack orders (managers can also cancel)</label>
  </>;
}

function Account({id,admin}:{id:string;admin:boolean}) {
  const base='/vendors/'+id;
  const [data,setData]=useState<Detail>();
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    let active=true;
    api<Detail>(base).then(d=>{if(active)setData(d);},e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[base,revision]);

  async function send(event:FormEvent<HTMLFormElement>,action:string,extra:object) {
    event.preventDefault();
    const form=event.currentTarget;
    const fields=new FormData(form);
    const body:Record<string,unknown>={action,...Object.fromEntries(fields),...extra};
    if (['update','invite'].includes(action)) {
      body.inventory=fields.has('inventory'); body.pack=fields.has('pack');
    }
    if (action==='rule') body.rate=Number(fields.get('rate'));
    if (action==='adjust') body.feeMinor=Number(fields.get('feeMinor'));
    if (['decide','remove','request','rule','adjust','verify'].includes(action) &&
      !window.confirm('Confirm '+(body.status??action)+' for this shop?')) return;
    setBusy(true);setError('');setNotice('');
    try {
      const path=['profile','invite','update','remove','revoke'].includes(action)?'/team':'/finance';
      const result=await api<{token?:string}|null>(base+path,{method:'POST',body});
      setNotice(result?.token?'Share this one-time code privately with the invited person. It expires in seven days. '+result.token:'Saved.');
      setData(undefined);setRevision(n=>n+1);
    } catch(e){setError((e as Error).message);} finally {setBusy(false);}
  }
  function form(action:string,title:string,children?:ReactNode,extra:object={}) {
    return <form className="form-stack" onSubmit={event=>void send(event,action,extra)}>
      {children}
      {['rule','adjust','request','verify','decide'].includes(action) && <label>Reason (shared with owner)<input name="reason" maxLength={500} required /></label>}
      <button disabled={busy}>{title}</button>
    </form>;
  }
  const p=data?.profile;
  const verified=data?.accounts.filter(a=>a.verified_at)??[];
  const accountLabel=(key:string)=>data?.accounts.find(a=>a.id===key)?.last_four;
  return <section style={{overflowWrap:'anywhere'}}>
    <p role="status">{notice}</p>
    {error && <p role="alert">{error}</p>}
    {data && <>
      <h2>Outstanding earnings · {formatLkr(data.outstanding)}</h2>
      <p>Includes pending payouts. Orders awaiting commission review are excluded.</p>
      <details className="panel"><summary>Business profile and staff</summary>
        {admin?<p>{p?.legal_name} · {p?.registration_ref} · {p?.district} · {p?.phone}</p>:
          form('profile','Save profile',<>
            <label>Legal name<input name="legalName" defaultValue={p?.legal_name} required /></label>
            <label>Business registration reference<input name="registration" defaultValue={p?.registration_ref} required /></label>
            <label>District<input name="district" defaultValue={p?.district} required /></label>
            <label>Phone<input name="phone" defaultValue={p?.phone} required /></label>
          </>)}
        {!admin && form('invite','Create invitation',<>
          <label>Staff email<input type="email" name="email" required /></label><Permissions />
        </>)}
        {data.members.map(m=><section key={m.id}>
          <h3>{m.email} · {m.staff_role}</h3>
          {!admin && m.staff_role!=='owner' && <>
            {form('update','Save permissions',<Permissions member={m}/>,{id:m.id})}
            {form('remove','Remove staff',null,{id:m.id})}
          </>}
        </section>)}
        {data.invites.map(i=><div key={i.id}>{i.email} · {i.status} · expires {i.expires_at.slice(0,10)}
          {!admin && i.status==='pending' && form('revoke','Revoke invitation',null,{id:i.id})}</div>)}
        <h3>Staff history</h3>
        {data.staffEvents.map(e=><p key={e.id}>{new Date(e.created_at).toLocaleString()} · {e.name} · {e.action} · {e.member_id??e.invitation_id}</p>)}
      </details>
      <details className="panel"><summary>Commissions and order earnings</summary>
        {admin && form('rule','Set rate for future deliveries',<>
          <label>Type<select name="kind"><option value="percent">Basis points (100 = 1%)</option><option value="fixed">Fixed LKR cents per order</option></select></label>
          <label>Rate<input name="rate" type="number" min="0" required /></label>
        </>)}
        {data.rules.map(r=><p key={r.id}>{new Date(r.created_at).toLocaleString()} · {r.kind==='percent'?r.rate/100+'%':formatLkr(r.rate)} · {r.reason}</p>)}
        {data.earnings.map(e=><div key={e.order_id}>
          <h3>Order {e.order_id} · {e.earned_at.slice(0,10)}</h3>
          <p>Goods {formatLkr(+e.gross_minor)} · {e.fee_minor==null?'Awaiting fee review':
            'Commission '+formatLkr(+e.fee_minor)+' · Net '+formatLkr(+e.gross_minor-Number(e.fee_minor))}
            {' · '}{e.status??(e.resolution==='pending'?'Return pending':'Unbatched')}</p>
          {admin && !e.status && form('adjust','Record commission',<label>Revised fee in LKR cents<input name="feeMinor" type="number" min="0" max={e.gross_minor} required /></label>,{orderId:e.order_id})}
        </div>)}
        <h3>Adjustment history</h3>
        {data.adjustments.map(a=><p key={a.id}>{a.order_id} · {a.previous_minor===null?'Unset':formatLkr(+a.previous_minor)} to {formatLkr(+a.revised_minor)} · {a.reason}</p>)}
      </details>
      <details className="panel"><summary>Payout accounts and payment history</summary>
        {!admin && form('account','Add payout account',<>
          <label>Account holder<input name="holder" required /></label>
          <label>Provider reference (no bank numbers)<input name="providerRef" required /></label>
          <label>Last four digits<input name="lastFour" pattern="[0-9]{4}" required /></label>
        </>)}
        {data.accounts.map(a=><div key={a.id}>
          <p>{a.holder} · ending {a.last_four} · {a.provider_ref} · {a.verified_at?'Verified':'Unverified'}</p>
          {admin && !a.verified_at && form('verify','Confirm account verification',null,{accountId:a.id})}
        </div>)}
        {!admin && !!verified.length && form('request','Request payout',<>
          <label>Verified destination<select name="accountId">{verified.map(a=><option key={a.id} value={a.id}>{a.holder} · {a.last_four}</option>)}</select></label>
          <label>Period<select name="cadence"><option value="weekly">Seven days</option><option value="monthly">Calendar month</option></select></label>
          <label>First day in UTC (day 1 for monthly)<input name="start" type="date" required /></label>
        </>)}
        {data.payouts.map(payout=><section key={payout.id}>
          <h3>{formatLkr(+payout.amount_minor)} · {payout.status} · ending {accountLabel(payout.account_id)}</h3>
          <p>{payout.id} · {payout.period_start.slice(0,10)} until {payout.period_end.slice(0,10)} (exclusive) · {payout.payment_ref}</p>
          {data.items.filter(i=>i.payout_id===payout.id).map(i=><p key={i.order_id}>{i.order_id} · {formatLkr(+i.amount_minor)}</p>)}
          {data.events.filter(e=>e.payout_id===payout.id).map(e=><p key={e.id}>{new Date(e.created_at).toLocaleString()} · {e.status} · {e.reason}</p>)}
          {admin && (payout.status==='pending'?['approved','rejected']:payout.status==='approved'?['paid','failed']:[]).map(status=>
            <div key={status}>{form('decide','Record as '+status,status==='paid'?
              <label>Completed external transfer reference (no funds sent here)<input name="reference" required /></label>:null,
            {status,payoutId:payout.id})}</div>)}
        </section>)}
      </details>
    </>}
  </section>;
}
