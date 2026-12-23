import { useState } from 'react';
import { createApi } from '@grocery/shared';

const api = createApi();
const kinds = ['identity','registration','address','payout'];
export function DocumentFields() {
  return <>
    <p>Enter private document references from your verification provider. Use letters, digits, underscores or hyphens. Do not enter account or ID numbers.</p>
    {kinds.map(kind=><div key={kind}>
      <label>{kind} reference<input required name={kind} minLength={4} maxLength={180} /></label>
      <label>{kind} expiry if applicable<input type="date" name={kind+'Expiry'} /></label>
    </div>)}
  </>;
}

export function applicationBody(data:FormData) {
  const documents = Object.fromEntries(kinds.map(kind=>[kind,{
    ref:data.get(kind),expiry:data.get(kind+'Expiry')||undefined,
  }]));
  return {email:data.get('email'),password:data.get('password'),shopName:data.get('shopName'),
    pickupAddress:data.get('pickupAddress'),documents};
}

export function AccountOptions() {
  const [mode,setMode] = useState('');
  const [notice,setNotice] = useState('');
  const [busy,setBusy] = useState(false);
  return <section>
    <button type="button" className="secondary" onClick={()=>{setNotice('');setMode(mode==='join'?'':'join');}}>Join shop staff</button>
    <button type="button" className="secondary" onClick={()=>{setNotice('');setMode(mode==='revise'?'':'revise');}}>Resubmit application</button>
    {mode && <form key={mode} className="form-stack" onSubmit={async event=>{
      event.preventDefault();
      const data=new FormData(event.currentTarget);
      setBusy(true);
      try {
        await api(mode==='join'?'/auth/accept-staff':'/auth/resubmit-shop',{method:'POST',
          body:mode==='join'?Object.fromEntries(data):applicationBody(data)});
        setNotice(mode==='join'?'Invitation accepted. Log in to continue.':'Revision submitted for review.');
        setMode('');
      } catch(error){setNotice((error as Error).message);} finally {setBusy(false);}
    }}>
      <label>Account email<input required name="email" type="email" /></label>
      <label>Account password<input required name="password" type="password" minLength={12} /></label>
      {mode==='join'?<>
        <p>Use your existing shop credentials or create a new staff account.</p>
        <label>Full name<input name="name" required /></label>
        <label>Private invitation code<input required name="token" autoComplete="off" /></label>
      </>:<>
        <label>Shop name<input name="shopName" required /></label>
        <label>Pickup address<input name="pickupAddress" required /></label>
        <DocumentFields />
      </>}
      <button disabled={busy}>{mode==='join'?'Accept invitation':'Send revision'}</button>
    </form>}
    <p role="status">{notice}</p>
  </section>;
}

interface History {
  versions:{version:number;shop_name:string;pickup_address:string;submitted_at:string}[];
  documents:{version:number;kind:string;file_ref:string;expires_on?:string;status:string}[];
  decisions:{id:string;version:number;decision:string;reason:string;reviewer_id:string;decided_at:string}[];
}
export function Review({id,status,done}:{id:string;status:string;done:(message:string)=>void}) {
  const [data,setData] = useState<History>();
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const base='/admin/shop-applications/'+id;
  async function load(path?:string,body?:object,message?:string) {
    setBusy(true);setError('');
    try {
      if(path) await api(base+path,{method:'POST',body});
      if(message) done(message);
      else setData(await api<History>(base+'/history'));
    } catch(e){setError((e as Error).message);} finally {setBusy(false);}
  }
  function decide(decision:string,message:string) {
    const reason=window.prompt('Reason for '+decision+' (visible to applicant)');
    if(reason?.trim()) void load('/review',{version:data?.versions[0]?.version,decision,reason},message);
  }
  return <div>
    <button disabled={busy} onClick={()=>void load()}>Review documents and history</button>
    {error && <p role="alert">{error}</p>}
    {data?.versions.map((v,index)=><section key={v.version}>
      <strong>Version {v.version} · {v.shop_name} · {v.pickup_address} · {new Date(v.submitted_at).toLocaleDateString()}</strong>
      {data.documents.filter(d=>d.version===v.version).map(d=><div key={d.kind}>
        <p>{d.kind} · {d.file_ref} · {d.status} {d.expires_on?.slice(0,10)}</p>
        {index===0 && status==='pending' && ['verified','invalid'].map(result=>
          <button className="secondary" key={result} disabled={busy || d.status===result}
            onClick={()=>void load('/verify',{version:v.version,kind:d.kind,status:result})}>
            {result==='verified'?'Verify':'Invalidate'} {d.kind}</button>)}
      </div>)}
      {data.decisions.filter(d=>d.version===v.version).map(d=><p key={d.id}>{d.decision} · {d.reason} · {d.reviewer_id} · {new Date(d.decided_at).toLocaleString()}</p>)}
    </section>)}
    {data && status==='pending' && <>
      <button disabled={busy} onClick={()=>decide('approved','Shop owner approved.')}>Approve</button>
      <button disabled={busy} onClick={()=>decide('rejected','Application declined.')}>Decline</button>
    </>}
    {data && status==='rejected' && <button disabled={busy} onClick={()=>decide('reopened','Reopened for revision.')}>Reopen for revision</button>}
  </div>;
}
