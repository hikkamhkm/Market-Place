import {lazy,Suspense,useEffect,useState} from 'react';
import {createApi} from '@grocery/shared';
import './dispatch-support.css';

const api=createApi();
const FleetMap=lazy(()=>import('./FleetMap'));
type Trip={deadline:number;originalDeadline:number;stale:boolean;late:boolean;atRisk:boolean;eta:number|null;
  position:{latitude:number;longitude:number}|null;last?:number};
type DispatchOrder={id:string;status:string;name:string;rider:string|null;reason?:string;escalated:boolean;
  pickupCode?:string;tracking?:Trip};
type Message={id:string;fromRider:boolean;message:string;reason?:string;state?:string;minutes?:number;at:string};
const time=(value:number|string)=>new Date(value).toLocaleTimeString();

function usePoll<T>(path:string,revision:number) {
  const [value,setValue]=useState<{data?:T;error?:string}>({});
  useEffect(()=>{
    let cancelled=false;
    let timer:ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const data=await api<T>(path);
        if(!cancelled) setValue({data});
      } catch(e) {
        if(!cancelled) setValue({error:(e as Error).message});
      }
      if(!cancelled) timer=setTimeout(()=>void poll(),5000);
    }
    void poll();
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[path,revision]);
  return value;
}

export function DispatchSupport({admin}:{admin:boolean}) {
  const [page,setPage]=useState(1);
  const [selected,setSelected]=useState('');
  const [revision,setRevision]=useState(0);
  const {data,error}=usePoll<{items:DispatchOrder[];more:boolean}>('/orders/dispatch/active?page='+page,revision);
  return <section className="dispatch-support">
    <h2>{admin?'Delivery dispatch':'Pickup desk'}</h2>
    <p>Refreshes every five seconds. Only share a pickup code with the assigned rider at handover.</p>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>Loading deliveries…</p>}
    {admin && data && <Suspense fallback={<p>Preparing map…</p>}><FleetMap select={setSelected}
      points={data.items.flatMap(item=>item.tracking?.position?[{...item.tracking.position,id:item.id,
        rider:item.rider??'Rider',late:item.tracking.late,risk:item.tracking.atRisk}]:[])}/></Suspense>}
    <div className="dispatch-list">
      {data?.items.map(item=><article key={item.id}>
        <strong>#{item.id.slice(0,8)} · {item.name}</strong>
        <span>{item.rider || 'Awaiting assignment'} · {item.status==='ready'?'Ready':'Picked up'}</span>
        {item.pickupCode && item.rider && <strong>Pickup code · {item.pickupCode}</strong>}
        {item.reason && <strong role="alert">{item.escalated?'Escalated · ':''}Delay · {item.reason}</strong>}
        {item.tracking && <>
          <span>Due {time(item.tracking.deadline)}</span>
          {item.tracking.eta && <span>Estimated arrival {time(item.tracking.eta)}</span>}
          {item.tracking.atRisk && !item.tracking.late && <strong>Possible delay</strong>}
          {item.tracking.late && <strong role="alert">Overdue</strong>}
          {item.tracking.stale && <strong role="alert">GPS offline</strong>}
          <button type="button" aria-pressed={selected===item.id} onClick={()=>setSelected(item.id)}>Open dispatch #{item.id.slice(0,8)}</button>
        </>}
      </article>)}
    </div>
    {data?.items.length===0 && <p>No ready or active deliveries.</p>}
    {(page>1 || data?.more) && <div>
      <button type="button" disabled={page===1} onClick={()=>setPage(page-1)}>Previous pickups</button>
      <button type="button" disabled={!data?.more} onClick={()=>setPage(page+1)}>More pickups</button>
    </div>}
    {admin && selected && <Conversation key={selected} id={selected} revision={revision} refresh={()=>setRevision(v=>v+1)}/>}
  </section>;
}

function Conversation({id,revision,refresh}:{id:string;revision:number;refresh:()=>void}) {
  const path='/orders/'+id+'/tracking';
  const {data,error}=usePoll<{messages:Message[];tracking:Trip|null;rider:string}>(path,revision);
  const [message,setMessage]=useState('');
  const [minutes,setMinutes]=useState('');
  const [busy,setBusy]=useState(false);
  const [failure,setFailure]=useState('');
  const trip=data?.tracking;
  const point=trip?.position;

  async function send(request?:Message,approve=false) {
    setBusy(true);
    setFailure('');
    try {
      const body=request?{type:'decision',id:String(request.id),approve,message,
        ...(approve && minutes && {minutes:Number(minutes)})}:{type:'chat',message};
      await api(path+'/update',{method:'POST',body});
      setMessage('');setMinutes('');refresh();
    }catch(e){setFailure((e as Error).message);}
    finally{setBusy(false);}
  }
  return <article>
    <h3>#{id.slice(0,8)} · {data?.rider}</h3>
    {(failure || error) && <p role="alert">{failure || error}</p>}
    {trip && <>
      <p>Pickup target {time(trip.originalDeadline)} · Current target {time(trip.deadline)}
        {trip.eta && ' · Estimated arrival '+ time(trip.eta)}</p>
      {trip.atRisk && <strong role="alert">Estimated arrival exceeds the target</strong>}
      {trip.last && <span>GPS updated {time(trip.last)}</span>}
      {point && <a href={'https://www.openstreetmap.org/?mlat='+point.latitude+'&mlon='+point.longitude+'#map=16/'+point.latitude+'/'+point.longitude}
        target="_blank" rel="noreferrer">View current rider location on OpenStreetMap</a>}
    </>}
    <div className="dispatch-thread">
      {data?.messages.map(m=><p key={m.id}><b>{m.fromRider?'Rider':'Dispatch'} · {time(m.at)}</b>
        {m.reason && ' · '+m.reason+' · '+(m.minutes?m.minutes+' min':'Unknown ETA')+' · '+m.state} {m.message}</p>)}
    </div>
    {trip ? <>
      <label>Reply or decision reason<input maxLength={500} value={message} onChange={e=>setMessage(e.target.value)}/></label>
      <button type="button" disabled={busy||!message.trim()} onClick={()=>void send()}>Send reply</button>
      {data?.messages.filter(m=>m.state==='pending').map(m=><div key={m.id}>
        <label>Extra minutes for {m.reason}
          <select value={minutes} onChange={e=>setMinutes(e.target.value)}>
            <option value="">{m.minutes?'Requested · '+m.minutes+' min':'Select minutes'}</option>
            {[5,10,15,20,30].map(n=><option key={n} value={n}>{n} min</option>)}
          </select>
        </label>
        <button type="button" disabled={busy||!message.trim()||(!minutes&&!m.minutes)} onClick={()=>void send(m,true)}>Approve extension</button>
        <button type="button" disabled={busy||!message.trim()} onClick={()=>void send(m)}>Reject extension</button>
      </div>)}
    </> : data && <p>Delivery tracking ended.</p>}
  </article>;
}
