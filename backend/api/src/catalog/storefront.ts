import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Router, type RequestHandler } from 'express';
import type { Knex } from 'knex';
import sharp from 'sharp';
import { z } from 'zod';
import { HttpError } from '../http.js';
import { currentActor, requireRole, type Actor } from '../identity/identity.js';
import { recordAdminAudit } from '../admin/controls.js';
import { notify } from '../admin/access.js';

const themes = ['green','blue','orange','purple','red','gold','black','rose'] as const;
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const settings = z.strictObject({
  theme:z.enum(themes), slogan:z.string().trim().max(100), aliases:z.string().trim().max(300),
  opens:time, closes:time, days:z.array(z.number().int().min(0).max(6)).max(7),
  latitude:z.number().min(-90).max(90).optional(), longitude:z.number().min(-180).max(180).optional(),
  radiusKm:z.number().positive().max(100).optional(), areaIds:z.array(z.uuid()).max(100),
  featured:z.array(z.uuid()).max(8).default([]),
  cardStyle:z.enum(['classic','compact','wide']).default('classic'),
  featuredCategories:z.string().trim().max(160).default(''),
}).refine(v => (v.latitude == null) === (v.longitude == null) && (!v.radiusKm || v.latitude != null),
  'Provide both shop coordinates when using a service radius.');
type Settings=z.infer<typeof settings>;
type Version={id:string;location_id:string;settings:Settings;status:string;logo:string|null;banner:string|null};
const image = z.string().max(2800000).optional().nullable();
const folder = resolve(process.env.MEDIA_DIR ?? '.local/media','branding');
const defaultBrand=(id:string):Settings=>({
  theme:themes[parseInt(id.slice(-4),16)%themes.length]!, slogan:'',aliases:'',opens:'00:00',closes:'00:00',
  days:[0,1,2,3,4,5,6], areaIds:[],featured:[],cardStyle:'classic',featuredCategories:'',
});

// Opening days are the days a shift starts, in Sri Lanka time, including overnight shifts.
export function isOpen(v:Pick<Settings,'opens'|'closes'|'days'>, now = new Date()) {
  const local = new Date(now.getTime() + 330*60000);
  const clock = local.toISOString().slice(11,16);
  const overnight = v.closes < v.opens;
  const day = (local.getUTCDay() + (overnight && clock < v.closes ? 6 : 0))%7;
  return v.days.includes(day) && (v.opens===v.closes || (overnight
    ? clock>=v.opens || clock<v.closes : clock>=v.opens && clock<v.closes));
}

export async function assertService(db:Knex,locationId:string,areaId:string,latitude?:number,longitude?:number) {
  const live = await db<Version>('storefront_versions').where({location_id:locationId,status:'approved'}).first();
  if (!live) return;
  const v=live.settings;
  if (!isOpen(v)) throw new HttpError(409,'SHOP_CLOSED','This shop is closed. Choose another shop.');
  if (v.areaIds.length && !v.areaIds.includes(areaId.toLowerCase())) {
    throw new HttpError(422,'OUTSIDE_AREA','This shop does not deliver to that area.');
  }
  if (v.radiusKm && v.latitude!=null && v.longitude!=null) {
    if (latitude==null || longitude==null) throw new HttpError(422,'PIN_REQUIRED','Select your delivery pin.');
    const r=Math.PI/180;
    const hav=Math.sin((latitude-v.latitude)*r/2)**2+
      Math.cos(latitude*r)*Math.cos(v.latitude*r)*Math.sin((longitude-v.longitude)*r/2)**2;
    if (12742 * Math.asin(Math.min(1,Math.sqrt(hav))) > v.radiusKm)
      throw new HttpError(422,'OUTSIDE_RADIUS','Delivery pin is outside this shop’s service radius.');
  }
}

export async function encodeBanner(input:string,logo:boolean,limit:number) {
  const bytes=Buffer.from(input,'base64');
  if (bytes.length>2000000) throw new HttpError(413,'IMAGE_SIZE','Choose a photo up to 2 MB.');
  const pipeline=sharp(bytes,{limitInputPixels:16000000,failOn:'error'});
  const metadata=await pipeline.metadata().catch(()=>null);
  if(!metadata || !['jpeg','png','webp'].includes(metadata.format) || (metadata.pages??1)>1)
    throw new HttpError(400,'IMAGE_FORMAT','Use a single JPG, PNG or WebP image.');
  pipeline.rotate().resize(logo?384:1200,logo?384:420,{fit:'cover'});
  for(const quality of [84,70,55,38]) {
    const data=await pipeline.clone().webp({quality}).toBuffer().catch(()=>null);
    if(!data) throw new HttpError(400,'INVALID_IMAGE','The image could not be decoded.');
    if(data.length <= limit) return data;
  }
  throw new HttpError(413,'IMAGE_SIZE','Try an image with less detail.');
}

async function saveImage(input:string,logo:boolean) {
  const data=await encodeBanner(input,logo,logo?100000:300000);
  const id=randomUUID();
  await mkdir(folder,{recursive:true});
  await writeFile(resolve(folder,id+'.webp'),data,{flag:'wx'});
  return id;
}

function locations(db:Knex,actor:Actor) {
  requireRole(actor,'shop','admin');
  const q=db('locations as l').select('l.id','l.name','l.kind').where('l.kind','shop').where('l.active',true);
  if(actor.role==='shop') q.join('location_memberships as m','l.id','m.location_id')
    .where({'m.user_id':actor.id,'m.staff_role':'owner'});
  return q;
}
function images(row:Version, preview=false) {
  const base='/api/v1/'+(preview?'branding':'storefront')+'/images/'+row.id+'/';
  return {logoUrl:row.logo?base+'logo':undefined,bannerUrl:row.banner?base+'banner':undefined};
}
async function validateSelection(tx:Knex,id:string,v:Settings) {
  const areas = await tx('delivery_areas').whereIn('id',v.areaIds).where({active:true});
  const products=await tx('location_products').where({location_id:id,active:true}).whereIn('product_id',v.featured);
  if(areas.length!==v.areaIds.length || products.length!==v.featured.length)
    throw new HttpError(409,'SELECTION_CHANGED','Check your selected delivery areas and featured products.');
}

export function storefrontRoutes(db:Knex,signedIn:RequestHandler) {
  const router=Router();
  router.get('/storefront',async(_req,res)=>{
    const rows=await db('locations as l').leftJoin('storefront_versions as b',function(){
      this.on('b.location_id','l.id').andOnVal('b.status','=','approved');
    }).where('l.active',true).select('l.id as shop','l.name','l.kind','b.*').orderBy('l.kind','desc').orderBy('l.name');
    const reviews=await db('shop_reviews as r').join('orders as o','o.id','r.order_id')
      .where('r.hidden',false).groupBy('o.location_id').select('o.location_id')
      .select(db.raw('ROUND(AVG((r.quality + r.packaging + r.service)/3),1) AS rating, COUNT(*) AS n'));
    const scores=new Map(reviews.map(r=>[r.location_id,{rating:Number(r.rating),reviewCount:Number(r.n)}]));
    const stores=rows.map(row=>{
      const brand:Settings=row.settings??defaultBrand(row.shop);
      return {id:row.shop,name:row.name,kind:row.kind,...brand,open:isOpen(brand),...images(row),...scores.get(row.shop)};
    });
    res.json({stores});
  });
  const serve=(preview:boolean):RequestHandler=>async(req,res)=>{
    const id=z.uuid().parse(req.params.id);
    const key=z.enum(['logo','banner']).parse(req.params.kind);
    const row=await db<Version>('storefront_versions').where({id}).first();
    if (!row || !row[key] || (preview
      ? !await locations(db,currentActor(res)).where('l.id',row.location_id).first()
      : row.status!=='approved'||!await db('locations').where({id:row.location_id,active:true}).first()))
      throw new HttpError(404,'IMAGE_UNAVAILABLE','Image unavailable.');
    res.set('Cache-Control','private, no-store').type('webp').sendFile(row[key]+'.webp',{root:folder});
  };
  router.get('/storefront/images/:id/:kind',serve(false));
  router.get('/branding/images/:id/:kind',signedIn,serve(true));
  router.get('/branding',signedIn,async(_req,res)=>{
    const shops=await locations(db,currentActor(res)).orderBy('l.name');
    const ids=shops.map(s=>s.id);
    const versions=await db('storefront_versions').whereIn('location_id',ids).orderBy('submitted_at','desc');
    const products=await db('location_products as s').join('products as p','s.product_id','p.id')
      .whereIn('s.location_id',ids).where('s.active',true).select('s.location_id','p.id','p.name');
    const areas=await db('delivery_areas').where({active:true}).orderBy('name').select('id','name');
    res.json({areas,shops:shops.map(shop=>({...shop,defaults:defaultBrand(shop.id),
      products:products.filter(p=>p.location_id===shop.id),
      history:versions.filter(v=>v.location_id===shop.id).map(v=>({
        id:v.id,status:v.status,settings:v.settings,reason:v.reason,at:v.submitted_at,...images(v,true)
      }))}))});
  });

  router.post('/branding/:id',signedIn,async(req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'shop');
    const location_id=z.uuid().parse(req.params.id);
    const input=z.strictObject({settings,logo:image,banner:image}).parse(req.body);
    if(!await locations(db,actor).where('l.id',location_id).first())
      throw new HttpError(404,'NOT_FOUND','Shop unavailable.');
    const files:Partial<Record<'logo'|'banner',string>>={};
    const id=randomUUID();
    try {
      for(const k of ['logo','banner'] as const) if(input[k]) files[k]=await saveImage(input[k],k==='logo');
      await db.transaction(async tx=>{
        if(!await locations(tx,actor).where('l.id',location_id).forUpdate().first())
          throw new HttpError(404,'NOT_FOUND','Shop unavailable.');
        const q=tx('storefront_versions').where({location_id});
        if(await q.clone().where({status:'pending'}).first()) throw new HttpError(409,'PENDING','A review is already pending.');
        const live=await q.clone().where({status:'approved'}).first();
        await validateSelection(tx,location_id,input.settings);
        await tx('storefront_versions').insert({id,location_id,submitted_by:actor.id,
          logo:input.logo===null?null:files.logo??live?.logo??null,
          banner:input.banner===null?null:files.banner??live?.banner??null,
          settings:JSON.stringify(input.settings)});
      });
    } catch(err) {
      await Promise.all(Object.values(files).map(file=>unlink(resolve(folder,file+'.webp')).catch(()=>{})));
      throw err;
    }
    res.status(201).json({id});
  });
  router.post('/branding/:id/review',signedIn,async(req,res)=>{
    const actor=currentActor(res);
    requireRole(actor,'admin');
    const id=z.uuid().parse(req.params.id);
    const {status,reason}=z.strictObject({status:z.enum(['approved','rejected']),reason:z.string().trim().min(1).max(500)}).parse(req.body);
    await db.transaction(async tx=>{
      const row=await tx<Version>('storefront_versions').where({id}).first();
      if(!row || !await locations(tx,actor).where('l.id',row.location_id).forUpdate().first())
        throw new HttpError(404,'NOT_FOUND','Storefront unavailable.');
      const updated=await tx('storefront_versions').where({id,status:'pending'})
        .update({status,reason,reviewed_at:new Date(),reviewed_by:actor.id});
      if(!updated) throw new HttpError(409,'STALE','This version was already reviewed.');
      if(status==='approved'){
        await validateSelection(tx,row.location_id,row.settings);
        await tx('storefront_versions').where({location_id:row.location_id,status:'approved'}).whereNot({id})
          .update({status:'superseded'});
      }
      await recordAdminAudit(tx,actor.id,{action:'branding_'+status,entityType:'storefront',entityId:id,reason,
        details:{locationId:row.location_id}});
      const owners=await tx('location_memberships').where({location_id:row.location_id,staff_role:'owner'});
      for(const owner of owners) await notify(tx,owner.user_id,'Storefront '+status+'. '+reason);
    });
    res.sendStatus(204);
  });
  return router;
}
