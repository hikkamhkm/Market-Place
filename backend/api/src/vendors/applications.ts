import type { Knex } from 'knex';
import { z } from 'zod';
import { HttpError } from '../http.js';

const kinds = ['identity','registration','address','payout'] as const;
const document = z.strictObject({
  ref:z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_-]{3,179}$/),
  expiry:z.iso.date().optional(),
});
export const submission = {
  shopName:z.string().trim().min(1).max(120), pickupAddress:z.string().trim().min(1).max(300),
  documents:z.record(z.enum(kinds),document),
};
export const versionInput = z.number().int().positive();
export const verification = z.strictObject({
  version:versionInput,kind:z.enum(kinds),status:z.enum(['verified','invalid']),
});

export async function snapshot(tx:Knex.Transaction,user_id:string,version:number,
  input:z.infer<z.ZodObject<typeof submission>>) {
  await tx('application_versions').insert({user_id,version,shop_name:input.shopName,pickup_address:input.pickupAddress});
  await tx('verification_documents').insert(kinds.map(kind=>({
    user_id,version,kind,file_ref:input.documents[kind].ref,expires_on:input.documents[kind].expiry??null,
  })));
}

export async function latest(tx:Knex,user_id:string) {
  const row = await tx('application_versions').where({user_id}).orderBy('version','desc').first();
  if (!row) throw new HttpError(404,'UNKNOWN_APPLICATION','Application not found.');
  return Number(row.version);
}

export async function requireVerified(tx:Knex,user_id:string,version:number) {
  const checked = await tx('verification_documents').where({user_id,version,status:'verified'})
    .where(q=>q.whereNull('expires_on').orWhere('expires_on','>=',new Date().toISOString().slice(0,10)));
  if (checked.length!==kinds.length) throw new HttpError(409,'VERIFICATION_REQUIRED','Verify every current document before approval.');
}
