import {useEffect, useState} from 'react';
import {AppState, Platform, StyleSheet, Text, TextInput, View} from 'react-native';
import * as Location from 'expo-location';
import {ApiError, type createApi} from '@grocery/shared';
import {Button, Feedback, Label, Row, TextLine, useAction} from '@grocery/mobile-ui';

type Api=ReturnType<typeof createApi>;
type Detail={
  now:number;
  tracking:{deadline:number;originalDeadline:number;late:boolean;stale:boolean}|null;
  messages:{id:string;message:string;reason?:string;state?:string;minutes?:number;fromRider:boolean}[];
};

function readPosition():Promise<{latitude:number;longitude:number;timestamp:number}> {
  if(Platform.OS==='web') return new Promise((resolve,reject)=>{
    if(!navigator.geolocation) return reject(new Error('GPS requires HTTPS or localhost.'));
    navigator.geolocation.getCurrentPosition(p=>resolve({latitude:p.coords.latitude,longitude:p.coords.longitude,timestamp:p.timestamp}),
      e=>reject(new Error(e.message)),{enableHighAccuracy:true,maximumAge:5000,timeout:15000});
  });
  return Location.getCurrentPositionAsync({accuracy:Location.Accuracy.High}).then(p=>({
    latitude:p.coords.latitude,longitude:p.coords.longitude,timestamp:p.timestamp,
  }));
}

export function GpsSender({api,id,stop}:{api:Api;id:string;stop:()=>void}) {
  const [error,setError]=useState('');
  useEffect(()=>{
    let cancelled=false;
    let timer:ReturnType<typeof setTimeout>;
    const post=(body:object)=>api('/orders/'+id+'/tracking/update',{method:'POST',body});
    async function send() {
      if(AppState.currentState==='active' || Platform.OS==='web') {
        try {
          if(Platform.OS!=='web' && !(await Location.getForegroundPermissionsAsync()).granted) {
            throw new Error('Allow location access in device settings.');
          }
          const point=await readPosition();
          if(cancelled) return;
          await post({type:'gps',...point,timestamp:Math.round(point.timestamp)});
          if(!cancelled) setError('');
        } catch(e) {
          if(cancelled) return;
          if(e instanceof ApiError && [401,403,404,409].includes(e.status) && e.code!=='GPS_TIME') return stop();
          setError((e as Error).message);
          await post({type:'offline'}).catch(()=>undefined);
        }
      }
      if(!cancelled) timer=setTimeout(()=>void send(),8500);
    }
    void send();
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[api,id,stop]);
  return <View style={styles.panel}>
    <TextLine>Sharing GPS for #{id.slice(0,8)}. Keep the app open.</TextLine>
    <Feedback error={error}/>
    <Button secondary label="Stop sharing GPS" onPress={()=>{
      stop();
      void api('/orders/'+id+'/tracking/update',{method:'POST',body:{type:'offline'}}).catch(()=>undefined);
    }}/>
  </View>;
}

const reasons=['Traffic','Heavy rain','Bike breakdown','Blocked road','Wrong address','No response','Damaged goods','Emergency','Other'];

export function DeliverySupport({id,api,sharing,start}:{id:string;api:Api;sharing:string;start:()=>void}) {
  const [data,setData]=useState<Detail>();
  const [error,setError]=useState('');
  const [offset,setOffset]=useState(0);
  const [now,setNow]=useState(Date.now);
  const [reason,setReason]=useState('');
  const [minutes,setMinutes]=useState<number>();
  const [message,setMessage]=useState('');
  const [report,setReport]=useState(false);
  const [revision,setRevision]=useState(0);
  const action=useAction();
  const path='/orders/'+id+'/tracking';
  useEffect(()=>{
    let cancelled=false;
    let timer:ReturnType<typeof setTimeout>;
    const clock=setInterval(()=>setNow(Date.now()),1000);
    async function poll() {
      try {
        const result=await api<Detail>(path);
        if(cancelled) return;
        setData(result);
        setOffset(result.now-Date.now());
        setError('');
        if(!result.tracking) return;
      }catch(e){
        if(cancelled) return;
        setError((e as Error).message);
      }
      timer=setTimeout(()=>void poll(),5000);
    }
    void poll();
    return ()=>{cancelled=true;clearTimeout(timer);clearInterval(clock);};
  },[path,api,revision]);

  function submit() {
    void action.run(async()=>{
      await api(path+'/update',{method:'POST',body:report ? {type:'delay',reason,minutes,message} : {type:'chat',message}});
      setReason('');setMinutes(undefined);setReport(false);setMessage('');setRevision(v=>v+1);
    });
  }
  const trip=data?.tracking;
  if(!trip) return <Feedback error={error}/>;
  const seconds=Math.ceil((trip.deadline-now-offset)/1000);
  const duration=Math.abs(seconds);
  return <View style={styles.panel}>
    <Feedback error={error}/>
    <Text style={[styles.time,{color:seconds<=120?'#a12915':seconds<=300?'#855400':'#105139'}]}>
      {seconds<=0?'Overdue':'Time left'} · {Math.floor(duration/60)}:{String(duration%60).padStart(2,'0')}
    </Text>
    <TextLine>Delivery target · {new Date(trip.deadline).toLocaleTimeString()}</TextLine>
    {trip.deadline!==trip.originalDeadline && <TextLine>Original target · {new Date(trip.originalDeadline).toLocaleTimeString()}</TextLine>}
    <TextLine muted>Park safely before using support. Never rush to meet a target.</TextLine>
    {!sharing && <Button label="Share GPS with customer and dispatch" onPress={()=>void action.run(async()=>{
      if(Platform.OS!=='web' && !(await Location.requestForegroundPermissionsAsync()).granted) {
        await api(path+'/update',{method:'POST',body:{type:'offline'}});
        throw new Error('Allow location in settings to share GPS.');
      }
      start();
    })}/>}
    {sharing && sharing!==id && <TextLine>Stop the other delivery’s GPS before sharing this one.</TextLine>}
    <Label>Dispatch chat</Label>
    {data?.messages.map(m=><TextLine key={m.id}>{m.fromRider?'You':'Dispatch'} · {m.reason && (m.reason+' · '+(m.minutes?m.minutes+' min':'Unknown ETA')+' · '+m.state+' ')}{m.message}</TextLine>)}
    <Button secondary label={report?'Back to chat':'Report delay'} onPress={()=>setReport(!report)}/>
    {report && <>
      <Label>What happened?</Label>
      <Row>{reasons.map(r=><Button key={r} label={r} secondary selected={reason===r} onPress={()=>setReason(r)}/>)}</Row>
      {!!reason && <>
        <Label>How much extra time do you need?</Label>
        <Row>{[5,10,15,0].map(n=><Button key={n} secondary selected={minutes===n} label={n?n+' min':'Not sure'} onPress={()=>setMinutes(n)}/>)}</Row>
      </>}
    </>}
    <TextInput style={styles.input} accessibilityLabel="Dispatch message" placeholder={report?'Optional details':'Message dispatch'}
      maxLength={500} value={message} onChangeText={setMessage}/>
    <Button label={report?'Send delay request':'Send message'} disabled={action.busy || (report?!reason||minutes===undefined:!message.trim())} onPress={submit}/>
    <Feedback error={action.error}/>
  </View>;
}

const styles=StyleSheet.create({
  panel:{padding:12,borderRadius:12,gap:10,backgroundColor:'#edf6f1'},
  time:{fontSize:24,fontWeight:'700',fontVariant:['tabular-nums']},
  input:{borderColor:'#94b7a8',borderWidth:1,borderRadius:8,padding:12,backgroundColor:'white'},
});
