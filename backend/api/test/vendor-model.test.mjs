import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {integration} from './support.mjs';

test('data dictionary and ER diagram cover the migrated schema',async t=>{
  const {db}=await integration(t);
  const doc=name=>readFile(new URL('../../../docs/'+name+'.md',import.meta.url),'utf8');
  const dictionary=await doc('VENDOR_DATA_DICTIONARY');
  const physical=(await doc('VENDOR_ER_MODEL')).replaceAll('\r\n','\n').split('## Physical relationships')[1];
  const sections=new Map(dictionary.split(/^### /m).slice(1).map(section=>{
    const [name,...lines]=section.split(/\r?\n/);
    return [name,lines.join('\n')];
  }));
  const [columns]=await db.raw(`SELECT TABLE_NAME t,COLUMN_NAME n,COLUMN_TYPE ty,IS_NULLABLE nullable
    FROM information_schema.columns WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME NOT IN ('knex_migrations','knex_migrations_lock')`);
  assert.equal(sections.size,new Set(columns.map(c=>c.t)).size);
  const quote=s=>String.fromCharCode(96)+s+String.fromCharCode(96);
  assert.equal(dictionary.split('\n').filter(line=>line.startsWith('| '+String.fromCharCode(96))).length,columns.length);
  for (const c of columns) {
    assert.ok(sections.get(c.t)?.includes('| '+quote(c.n)+' | '+quote(c.ty)+' | '+c.nullable.toLowerCase()+' |'),c.t+'.'+c.n);
  }
  const [keys]=await db.raw(`SELECT TABLE_NAME t, REFERENCED_TABLE_NAME parent,
    GROUP_CONCAT(COLUMN_NAME ORDER BY ORDINAL_POSITION SEPARATOR ', ') cols,
    GROUP_CONCAT(REFERENCED_COLUMN_NAME ORDER BY ORDINAL_POSITION SEPARATOR ', ') refs
    FROM information_schema.key_column_usage WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
    GROUP BY TABLE_NAME,CONSTRAINT_NAME,REFERENCED_TABLE_NAME`);
  assert.equal(physical.split('\n').filter(line=>line.includes(' : "')).length,keys.length);
  for (const k of keys) {
    assert.ok(sections.get(k.t).includes('Foreign key '+quote(k.cols)+' → '+quote(k.parent+'('+k.refs+')')),k.t);
    assert.ok(physical.split('\n').some(line=>line.trim().startsWith(k.parent+' ') && line.endsWith(' '+k.t+' : "'+k.cols+'"')),k.t);
  }
});
