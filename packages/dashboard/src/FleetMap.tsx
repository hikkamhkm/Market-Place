import {useEffect,useRef,useState} from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

type Point={id:string;rider:string;latitude:number;longitude:number;late:boolean;risk:boolean};
export default function FleetMap({points,select}:{points:Point[];select:(id:string)=>void}) {
  const [open,setOpen]=useState(false);
  const container=useRef<HTMLDivElement>(null);
  const map=useRef<L.Map|null>(null);
  const [fit,setFit]=useState(0);
  const [failed,setFailed]=useState(false);
  const active=open && points.length>0;
  useEffect(()=>{
    if(!active || !container.current)return;
    const instance=L.map(container.current,{scrollWheelZoom:false});
    map.current=instance;
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
      maxZoom:18,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
    }).on('tileerror',()=>setFailed(true)).addTo(instance);
    return ()=>{instance.remove();map.current=null;};
  },[active,fit]);
  useEffect(()=>{
    const instance=map.current;
    if(!instance || !active)return;
    const layer=L.layerGroup().addTo(instance);
    const bounds=L.latLngBounds([]);
    for(const point of points){
      const pos=L.latLng(point.latitude,point.longitude);
      bounds.extend(pos);
      const label=document.createElement('span');
      label.textContent=point.rider+' · #'+point.id.slice(0,8);
      L.circleMarker(pos,{radius:10,color:'#fff',weight:2,fillOpacity:1,
        fillColor:point.late?'#bb2626':point.risk?'#b36806':'#126346'})
        .bindTooltip(label).on('click',()=>select(point.id)).addTo(layer);
    }
    if(!instance.getZoom())instance.fitBounds(bounds,{padding:[35,35],maxZoom:15});
    return ()=>{layer.remove();};
  },[active,points,select,fit]);
  return <div>
    <button className="secondary" onClick={()=>setOpen(!open)}>{open?'Hide live map':'Show live map'} ({points.length})</button>
    {open && !active && <p>No recent GPS positions on this page.</p>}
    {active && <>
      <button className="secondary" onClick={()=>setFit(n=>n+1)}>Fit all riders</button>
      <p>Green · on time / Amber · possible delay / Red · overdue. Select a marker to open dispatch.</p>
      {failed && <p role="status">Some map tiles could not load. Use the order cards below.</p>}
      <div ref={container} aria-label="Current delivery locations" style={{height:320,width:'100%',isolation:'isolate'}}/>
    </>}
  </div>;
}
