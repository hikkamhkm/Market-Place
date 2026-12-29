import { useMemo, useState } from 'react';
import { Platform, Pressable, Text } from 'react-native';
import { createApi, type Order } from '@grocery/shared';
import { Button, Card, Feedback, Field, Label, Row, TextLine, useAction, useRemote } from '@grocery/mobile-ui';

const base = process.env.EXPO_PUBLIC_API_URL ??
  (Platform.OS==='web'?'':Platform.OS==='android'?'http://10.0.2.2:3000':'http://127.0.0.1:3000');
const aspects={quality:'Product quality',packaging:'Packaging',service:'Shop service',rider:'Rider service'};
type Scores=Record<keyof typeof aspects,number>;
type Details={
  review?:Scores & {comment:string;reply?:string;hidden:boolean};
  complaints:{id:string;category:string;description:string;status:string;response?:string;resolution?:string;hasEvidence:boolean}[];
};
const categories=['Wrong product','Missing product','Damaged product','Expired product','Poor quality',
  'Delivery delay','Payment issue','Other'];

export function Community({order,token}:{order:Order;token:string}) {
  const api=useMemo(()=>createApi({base,token}),[token]);
  const path='/community/orders/'+order.id;
  const [revision,reload]=useState(0);
  const {data,error,pending}=useRemote<Details>(api,path,revision);
  const action=useAction();
  const [scores,setScores]=useState<Scores>({quality:0,packaging:0,service:0,rider:0});
  const [comment,setComment]=useState('');
  const [category,choose]=useState('');
  const [description,describe]=useState('');
  const refresh=()=>reload(n=>n+1);
  function send(body:object) {
    void action.run(async()=>{
      await api(path,{method:'POST',body});
      choose(''); describe(''); refresh();
    });
  }
  function upload(id:string,file:File) {
    void action.run(async()=>{
      if(file.size>2097152) throw new Error('Choose an image up to 2 MB.');
      const res=await fetch(base.replace(/\/$/,'')+'/api/v1/community/evidence/'+id,{
        method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':file.type},body:file
      });
      if(!res.ok) throw new Error('Could not attach the photo. Check the image and case status.');
      refresh();
    });
  }
  if(!data) return <Feedback pending={pending} error={error} refresh={refresh}/>;
  const review=data.review;
  return <>
    {order.status==='delivered' && <Card>
      <Label>{review?'Your verified review':'Rate this order'}</Label>
      {(Object.keys(aspects) as (keyof Scores)[]).map(key=><Row key={key}>
        <TextLine>{aspects[key]}</TextLine>
        {review?<TextLine>{review[key]} / 5</TextLine>:[1,2,3,4,5].map(n=>
          <Pressable key={n} accessibilityRole="button" accessibilityLabel={aspects[key]+' '+n+' of 5'}
            accessibilityState={{selected:n===scores[key]}} onPress={()=>setScores({...scores,[key]:n})}>
            <Text style={{fontSize:25,padding:5,color:n<=scores[key]?'#916000':'#617168'}}>{n<=scores[key]?'★':'☆'}</Text>
          </Pressable>)}
      </Row>)}
      {review?<><TextLine>{review.comment}</TextLine>
        {!!review.hidden && <TextLine muted>Hidden by a moderator</TextLine>}
        {!!review.reply && <TextLine>Shop reply · {review.reply}</TextLine>}</>:<>
        <TextLine muted>Shop ratings and comments are public. Rider ratings are private. Leave out personal details.</TextLine>
        <Field label="Review (optional)" value={comment} onChangeText={setComment} multiline maxLength={800}/>
        <Button label="Submit review" disabled={action.busy||Object.values(scores).includes(0)}
          onPress={()=>send({action:'review',...scores,comment})}/>
      </>}
    </Card>}
    <Card>
      <Row><Label>Order support</Label><Button secondary label="Refresh cases" onPress={refresh}/></Row>
      {data.complaints.map(c=><Card key={c.id}>
        <Label>{c.category} · {c.status}</Label>
        <TextLine>{c.description}</TextLine>
        {!!c.response && <TextLine>Shop response · {c.response}</TextLine>}
        {!!c.resolution && <TextLine>Support · {c.resolution}</TextLine>}
        {c.hasEvidence?<TextLine muted>Photo attached for support</TextLine>:
          ['open','investigating'].includes(c.status) && (Platform.OS==='web'?
            <label>Attach photo for admin (up to 2 MB)
              <input type="file" accept="image/jpeg,image/png,image/webp" disabled={action.busy}
                onChange={e=>{const f=e.target.files?.[0];if(f)upload(c.id,f);e.target.value='';}}/>
            </label>:<TextLine muted>Use the web app to attach a photo.</TextLine>)}
      </Card>)}
      {!category?<Button secondary label="Report an issue" onPress={()=>choose('Other')}/>:<>
        <Row>{categories.map(c=><Button key={c} label={c} secondary selected={category===c} onPress={()=>choose(c)}/>)}</Row>
        <Field label="What happened?" value={description} multiline maxLength={1000} onChangeText={describe}/>
        <TextLine muted>Support may share your report with the shop. Leave out private details.</TextLine>
        <Row><Button label="Submit complaint" disabled={action.busy||!description.trim()}
          onPress={()=>send({action:'complaint',category,description})}/>
          <Button secondary label="Cancel report" onPress={()=>choose('')}/></Row>
      </>}
      <Feedback error={action.error}/>
    </Card>
  </>;
}
