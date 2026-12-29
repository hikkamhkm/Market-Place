import { useEffect, useState, type FormEvent } from 'react';
import { createApi } from '@grocery/shared';
import './storefront.css';

const api=createApi();
const palette={green:'#17634c',blue:'#145f95',purple:'#693b9e',red:'#ae2435',orange:'#a34011',gold:'#835806',black:'#21242c',rose:'#a12560'};
const weekdays=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
type Option={id:string;name:string};
type Brand={theme:keyof typeof palette;aliases:string;slogan:string;days:number[];opens:string;closes:string;
  areaIds:string[];latitude?:number;longitude?:number;radiusKm?:number;featured:string[];cardStyle:string;featuredCategories:string};
type Version={id:string;settings:Brand;logoUrl?:string;bannerUrl?:string;status:string;reason?:string;at:string};
type Shop=Option & {products:Option[];defaults:Brand;history:Version[]};
type Catalogue={areas:Option[];shops:Shop[]};

function Preview({name,settings,logo,banner}:{name:string;settings:Brand;logo?:string;banner?:string}) {
  return <div className="brand-sample" style={{backgroundColor:palette[settings.theme]}}>
    {banner && <img src={banner} alt="Shop cover" />}
    <div>{logo && <img src={logo} alt="Shop logo" />}<div><strong>{name}</strong>
      <div>{settings.slogan}</div></div></div>
  </div>;
}

function Summary({shop,version,areas}:{shop:Shop;version:Version;areas:Option[]}) {
  const b=version.settings;
  return <article>
    <Preview name={shop.name} settings={b} logo={version.logoUrl} banner={version.bannerUrl}/>
    <p>{b.theme} · {b.cardStyle} cards · {b.aliases || 'No search aliases'}</p>
    <p>{b.days.map(d=>weekdays[d]).join(', ') || 'Closed'} · {b.opens} – {b.closes} (Sri Lanka)</p>
    <p>Coverage · {b.areaIds.length?b.areaIds.map(id=>areas.find(a=>a.id===id)?.name??'Inactive area').join(', '):'All active areas'}</p>
    {b.latitude!=null && <p>Shop pin · {b.latitude}, {b.longitude} {b.radiusKm && ' · '+b.radiusKm+' km radius'}</p>}
    <p>{b.featuredCategories} {shop.products.filter(p=>b.featured.includes(p.id)).map(p=>p.name).join(', ')}</p>
    {version.reason && <p>{version.reason}</p>}
  </article>;
}

function EditBrand({shop,areas,live,submit,busy}:{shop:Shop;areas:Option[];live?:Version;submit:(body:unknown)=>void;busy:boolean}) {
  const recent=shop.history[0];
  const [b,set]=useState(recent?.settings??shop.defaults);
  const [photos,change]=useState<Record<string,string|null>>({});
  const [warning,warn]=useState('');
  const setValue=(fields:Partial<Brand>)=>set(before=>({...before,...fields}));
  function photo(kind:string,file?:File){
    if(!file)return;
    if(file.size>2000000 || !['image/png','image/jpeg','image/webp'].includes(file.type)){
      warn('Choose a JPEG, PNG or WebP up to 2 MB.');return;
    }
    const reader=new FileReader();
    reader.onload=()=>{warn('');change(old=>({...old,[kind]:String(reader.result)}));};
    reader.onerror=()=>warn('Could not read the selected image.');
    reader.readAsDataURL(file);
  }
  const preview=(key:string,url?:string)=>key in photos?photos[key]??undefined:url;
  return <form className="form-stack" onSubmit={e=>{
    e.preventDefault();
    const files=Object.fromEntries(Object.entries(photos).map(([k,v])=>[k,v===null?null:v.split(',')[1]]));
    submit({settings:b,...files});
  }}>
    <Preview name={shop.name} settings={b} logo={preview('logo',live?.logoUrl)} banner={preview('banner',live?.bannerUrl)}/>
    {recent?.status==='rejected' && <p role="alert">Changes requested · {recent.reason}. Reselect replacement images before resubmitting.</p>}
    <div className="brand-grid">{Object.entries(palette).map(([key,color])=>
      <button type="button" key={key} style={{backgroundColor:color,color:'white'}} aria-pressed={b.theme===key}
        onClick={()=>setValue({theme:key as Brand['theme']})}>{b.theme===key?'✓ ':''}{key}</button>)}</div>
    <label>Shop slogan<input maxLength={100} value={b.slogan} onChange={e=>setValue({slogan:e.target.value})}/></label>
    <label>Search names in Tamil, Sinhala and English<input maxLength={300} value={b.aliases} onChange={e=>setValue({aliases:e.target.value})}/></label>
    {['logo','banner'].map(k=><div key={k}><label>{k==='logo'?'Square logo · 100 KB stored':'Wide cover · 300 KB stored'}
      <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>photo(k,e.target.files?.[0])}/></label>
      <button type="button" className="secondary" onClick={()=>{warn('');change(old=>({...old,[k]:null}));}}>Remove {k}</button></div>)}
    {warning && <p role="alert">{warning}</p>}
    <label>Product cards<select value={b.cardStyle} onChange={e=>setValue({cardStyle:e.target.value})}>
      <option>classic</option><option>compact</option><option>wide</option></select></label>
    <label>Featured categories, separated by commas<input value={b.featuredCategories} maxLength={160} onChange={e=>setValue({featuredCategories:e.target.value})}/></label>
    <details><summary>Featured products · {b.featured.length} of 8</summary>
      {shop.products.map(p=><label key={p.id}><input type="checkbox" checked={b.featured.includes(p.id)}
        disabled={b.featured.length>=8&&!b.featured.includes(p.id)}
        onChange={e=>setValue({featured:e.target.checked?[...b.featured,p.id]:b.featured.filter(id=>id!==p.id)})}/>{p.name}</label>)}
    </details>
    <h3>Opening hours</h3>
    <p>Sri Lanka time. Matching hours mean all day. Clear all days to close.</p>
    <div className="brand-grid">{weekdays.map((day,i)=><label key={day}><input type="checkbox" checked={b.days.includes(i)}
      onChange={e=>setValue({days:e.target.checked?[...b.days,i]:b.days.filter(d=>d!==i)})}/>{day}</label>)}</div>
    <div className="field-pair">{(['opens','closes'] as const).map(k=><label key={k}>{k}<input type="time" required value={b[k]} onChange={e=>setValue({[k]:e.target.value})}/></label>)}</div>
    <h3>Delivery coverage</h3><p>Leave all areas unchecked to serve every active area. A radius requires a shop pin and a customer delivery pin.</p>
    <div className="brand-grid">{areas.map(a=><label key={a.id}><input type="checkbox" checked={b.areaIds.includes(a.id)}
      onChange={e=>setValue({areaIds:e.target.checked?[...b.areaIds,a.id]:b.areaIds.filter(id=>id!==a.id)})}/>{a.name}</label>)}</div>
    {(['latitude','longitude','radiusKm'] as const).map(k=><label key={k}>{k==='radiusKm'?'Service radius (km)':'Public shop '+k}
      <input type="number" step="any" min={k==='radiusKm'?0.01:k==='latitude'?-90:-180} max={k==='radiusKm'?100:k==='latitude'?90:180}
        value={b[k]??''} onChange={e=>setValue({[k]:e.target.value===''?undefined:Number(e.target.value)})}/></label>)}
    <button disabled={busy||!!warning}>Submit storefront for approval</button>
  </form>;
}

export function Branding({admin}:{admin:boolean}) {
  const [data,setData]=useState<Catalogue>();
  const [selected,select]=useState('');
  const [revision,refresh]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    let active=true;
    api<Catalogue>('/branding').then(value=>{if(active)setData(value);},e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[revision]);
  const pending=(s:Shop)=>s.history.find(v=>v.status==='pending');
  const shop=data?.shops.find(s=>s.id===selected)??data?.shops.find(pending)??data?.shops[0];
  const draft=shop&&pending(shop);
  const live=shop?.history.find(v=>v.status==='approved');
  async function save(path:string,body:unknown){
    setBusy(true);setError('');setNotice('');
    try{
      await api(path,{method:'POST',body});
      setData(undefined);refresh(r=>r+1);setNotice(admin?'Decision saved.':'Submitted for review.');
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  function review(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(draft)void save('/branding/'+draft.id+'/review',Object.fromEntries(new FormData(e.currentTarget)));
  }
  return <section className="panel brand-editor">
    <button className="secondary" onClick={()=>{setError('');refresh(r=>r+1);}}>Refresh shops</button>
    {notice && <p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
    {data && !shop && <p>No active shops available for this account.</p>}
    {shop && data && <>
      <label>Storefront<select value={shop.id} onChange={e=>{select(e.target.value);setError('');setNotice('');}}>
        {data.shops.map(s=><option key={s.id} value={s.id}>{s.name}{pending(s)?' · Pending':''}</option>)}
      </select></label>
      {live && <details open={admin}><summary>Current storefront</summary><Summary shop={shop} areas={data.areas} version={live}/></details>}
      {draft?<><h3>Pending approval</h3><Summary shop={shop} areas={data.areas} version={draft}/>
        {admin&&<form key={draft.id} className="form-stack" onSubmit={review}>
          <label>Decision<select name="status" required defaultValue=""><option value="" disabled>Select decision</option>
            <option value="approved">Approve</option><option value="rejected">Request changes</option></select></label>
          <label>Reason for owner<input name="reason" maxLength={500} required/></label>
          <button disabled={busy}>Save branding decision</button>
        </form>}</>:admin?<p>No changes awaiting review.</p>:
          <EditBrand key={shop.id} shop={shop} areas={data.areas} live={live} busy={busy} submit={body=>void save('/branding/'+shop.id,body)}/>}
      <h3>Version history</h3>
      {shop.history.map(v=><details key={v.id}><summary>{new Date(v.at).toLocaleString()} · {v.status}</summary>
        <Summary version={v} shop={shop} areas={data.areas}/></details>)}
    </>}
  </section>;
}
