import { useEffect, useMemo, useState } from 'react';
import { Image, Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { Button, Feedback, Label, TextLine, useAction } from '@grocery/mobile-ui';
import { createApi, type Order } from '@grocery/shared';

const base = process.env.EXPO_PUBLIC_API_URL ??
  (Platform.OS==='web'?'':Platform.OS==='android'?'http://10.0.2.2:3000':'http://127.0.0.1:3000');

type Point = {latitude:number;longitude:number};
type Detail = {
  status:string; verifiedHandover:boolean; rider?:string; deliveryCode?:string;
  tracking:null|{deadline:number;eta:number|null;meters:number|null;stale:boolean;last?:number;
    late:boolean;nearby:boolean;position:Point|null};
};
const clock = (time:number)=>new Date(time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});

export function Tracking({order,token,onStatusChange}:{order:Order;token:string;onStatusChange:()=>void}) {
  const {id,status}=order;
  const api = useMemo(()=>createApi({base,token}),[token]);
  const [data,setData]=useState<Detail>();
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const enable=useAction();
  const path='/orders/'+id+'/tracking';
  useEffect(()=>{
    let cancelled=false;
    let timer:ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result=await api<Detail>(path);
        if(cancelled) return;
        setData(result);
        setError('');
        if (result.status !== status) onStatusChange();
        if(['delivered','returned','cancelled'].includes(result.status)) return;
      } catch(e) {
        if(cancelled) return;
        setData(undefined);
        setError((e as Error).message);
      }
      timer=setTimeout(()=>void poll(),6000);
    }
    void poll();
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[api,path,status,revision,onStatusChange]);
  if (['delivered','returned','cancelled'].includes(status)) return null;
  if (!data) return <Feedback error={error}/>;
  if (['placed','packing','ready'].includes(data.status)) return <View style={styles.panel}>
    <Label>Handover verification</Label>
    {data.verifiedHandover ? <TextLine>Codes enabled. Your delivery code will appear after pickup.</TextLine> :
      <><TextLine>Require a pickup code from the store and a delivery code from you for this order.</TextLine>
        <Button secondary label="Enable handover codes" disabled={enable.busy} onPress={()=>void enable.run(async()=>{
          await api(path+'/update',{method:'POST',body:{type:'enable'}});
          setRevision(v=>v+1);
        })}/></>}
    <Feedback error={enable.error}/>
  </View>;
  const trip=data.tracking;
  if(!trip) return null;
  return <View style={styles.panel}>
    <Label>{data.rider || 'Your rider'} · {trip.nearby?'Nearby':'Out for delivery'}</Label>
    <Text style={styles.time}>{trip.eta ? 'Estimated arrival '+clock(trip.eta) : 'Delivery target '+clock(trip.deadline)}</Text>
    {trip.eta && <TextLine>{((trip.meters??0)/1000).toFixed(2)} km straight line · Approximate, excludes traffic</TextLine>}
    {trip.late && <TextLine>Past delivery target. Dispatch can review this order.</TextLine>}
    {trip.stale && <TextLine>Rider location unavailable. Reconnecting…</TextLine>}
    {!trip.last && !trip.stale && <TextLine>Waiting for rider GPS…</TextLine>}
    {!!trip.last && <TextLine muted>Last location update · {new Date(trip.last).toLocaleTimeString()}</TextLine>}
    {trip.position && <RiderMap point={trip.position}/>}
    {data.deliveryCode && <><Label>Delivery code · {data.deliveryCode}</Label>
      <TextLine>Only share this with the rider when you receive your items.</TextLine></>}
  </View>;
}

// Web Mercator tiles keep the marker centered without sending order details to a map provider.
function RiderMap({point}:{point:Point}) {
  const [show,setShow]=useState(false);
  const [failed,setFailed]=useState(false);
  const [width,setWidth]=useState(300);
  const count=2**15;
  const lat=Math.max(-85,Math.min(85,point.latitude))*Math.PI/180;
  const x=(point.longitude+180)/360*count;
  const y=(1-Math.asinh(Math.tan(lat))/Math.PI)/2*count;
  const url='https://www.openstreetmap.org/?mlat='+point.latitude+'&mlon='+point.longitude+'#map=15/'+point.latitude+'/'+point.longitude;
  return <>
    <Button secondary label={show?'Hide live map':'Show live map · OpenStreetMap'} onPress={()=>{setFailed(false);setShow(v=>!v);}}/>
    {show && !failed && <View style={styles.map} onLayout={event=>setWidth(event.nativeEvent.layout.width)}>
      {[-1,0,1].flatMap(dx=>[-1,0,1].map(dy=>{
        const col=Math.floor(x)+dx, row=Math.floor(y)+dy;
        const left=width/2+256*(col-x),top=100+256*(row-y);
        if(left>=width || left<=-256 || top>=200 || top<=-256) return null;
        return <Image key={col+'-'+row} onError={()=>setFailed(true)}
          source={{uri:'https://tile.openstreetmap.org/15/'+((col+count)%count)+'/'+row+'.png',
            headers:{'User-Agent':'EasternFreshDelivery/1.0'}}}
          style={{position:'absolute',width:256,height:256,left,top}}/>;
      }))}
      <View accessibilityLabel="Rider location" style={styles.pin}/>
      <Text style={styles.credit} onPress={()=>void Linking.openURL('https://www.openstreetmap.org/copyright')}>© OpenStreetMap contributors</Text>
    </View>}
    {show && failed && <Button secondary label="Open rider position in browser" onPress={()=>void Linking.openURL(url)}/>}
  </>;
}

const styles=StyleSheet.create({
  panel:{backgroundColor:'#edf7f2',padding:14,borderRadius:14,gap:8},
  time:{fontSize:19,fontWeight:'700',color:'#174736'},
  map:{width:'100%',maxWidth:500,height:200,overflow:'hidden',alignItems:'center',justifyContent:'center',backgroundColor:'#dae4e0'},
  pin:{width:22,height:22,borderRadius:11,backgroundColor:'#08604a',borderWidth:3,borderColor:'white'},
  credit:{position:'absolute',bottom:0,right:0,backgroundColor:'white',fontSize:11,color:'#124f41',padding:2},
});
