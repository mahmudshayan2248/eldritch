import { createHash } from 'node:crypto';
import { existsSync, readFileSync, openSync, writeSync, closeSync, fsyncSync, truncateSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
export const digest = value => createHash('sha256').update(value).digest('hex');
export function readExperiments(dir, { recoverTail = false } = {}) {
  const file=join(dir,'experiments.jsonl');
  if(!existsSync(file)) return [];
  if(statSync(file).size>16*1024*1024) throw Error('Journal budget exhausted');
  let text=readFileSync(file,'utf8');
  if(text && !text.endsWith('\n')) {
    if(!recoverTail) throw Error('Interrupted journal tail');
    const end=text.lastIndexOf('\n')+1;
    // Preserve incomplete bytes for diagnosis before truncating to last committed record.
    const fd=openSync(join(dir,'interrupted-tail-'+Date.now()+'.txt'),'wx',0o600);
    try { writeSync(fd,text.slice(end)); fsyncSync(fd); } finally { closeSync(fd); }
    truncateSync(file,Buffer.byteLength(text.slice(0,end))); text=text.slice(0,end);
  }
  const records=[]; let previous='0'.repeat(64);
  for(const line of text.split('\n').filter(Boolean)) {
    const row=JSON.parse(line); const {hash,...payload}=row;
    if(row.seq!==records.length+1 || row.previous!==previous || hash!==digest(JSON.stringify(payload))) throw Error('Experiment journal integrity failure');
    records.push(row); previous=hash;
  }
  return records;
}
export function recordExperiment(dir,event) {
  mkdirSync(dir,{recursive:true});
  const rows=readExperiments(dir);
  const payload={seq:rows.length+1,previous:rows.at(-1)?.hash??'0'.repeat(64),event};
  const row={...payload,hash:digest(JSON.stringify(payload))};
  const fd=openSync(join(dir,'experiments.jsonl'),'a',0o600);
  try { writeSync(fd,JSON.stringify(row)+'\n'); fsyncSync(fd); } finally { closeSync(fd); }
  return row;
}
