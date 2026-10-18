// A deterministic record schema engine for Phase 16 capability packs.
// Runs locally, never executes supplied code, never performs I/O.
import { createHash } from "node:crypto";
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const plain=v=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&
  Object.getPrototypeOf(v)===Object.prototype;
function safeJson(value,depth=0){
  if(depth>8)throw Error("Excessive input nesting");
  if(value===null||typeof value==="string"||typeof value==="boolean")return value;
  if(typeof value==="number"&&Number.isFinite(value))return value;
  if(Array.isArray(value)){
    if(value.length>256)throw Error("Excessive list capacity");
    return value.map(v=>safeJson(v,depth+1));
  }
  if(!plain(value))throw Error("Unsafe record object");
  const keys=Object.keys(value);
  if(keys.length>128)throw Error("Record contains too many keys");
  const result={};
  for(const key of keys.sort()){
    if(["__proto__","prototype","constructor"].includes(key))throw Error("Unsafe record field");
    result[key]=safeJson(value[key],depth+1);
  }
  return result;
}
export function validateField(def,value){
  if(value===undefined)return def.required?{ok:false,reason:"missing"}:{ok:true,normalized:null};
  if(def.kind==="integer"){
    if(!Number.isSafeInteger(value)||value<def.min||value>def.max)
      return {ok:false,reason:"integer-range"};
    return {ok:true,normalized:value};
  }
  if(def.kind==="decimal"){
    if(typeof value!=="number"||!Number.isFinite(value)||
      value<def.min||value>def.max)return {ok:false,reason:"decimal-range"};
    return {ok:true,normalized:value};
  }
  if(def.kind==="text"){
    if(typeof value!=="string"||value.length<def.min||value.length>def.max||
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value))
      return {ok:false,reason:"text-length"};
    return {ok:true,normalized:value.normalize("NFC")};
  }
  if(def.kind==="flag"){
    return typeof value==="boolean"?{ok:true,normalized:value}:
      {ok:false,reason:"boolean-required"};
  }
  if(def.kind==="enum"){
    return def.allowed.includes(value)?{ok:true,normalized:value}:
      {ok:false,reason:"enum-disallowed"};
  }
  if(def.kind==="tags"){
    if(!Array.isArray(value)||value.length>def.max||
      value.some(tag=>typeof tag!=="string"||tag.length<1||tag.length>64||
        !/^[a-z0-9][a-z0-9:_-]*$/.test(tag))||
      new Set(value).size!==value.length)return {ok:false,reason:"invalid-tags"};
    return {ok:true,normalized:[...value].sort()};
  }
  if(def.kind==="timestamp"){
    return Number.isSafeInteger(value)&&value>=0&&value<=8640000000000000?
      {ok:true,normalized:value}:{ok:false,reason:"invalid-time"};
  }
  throw Error("Unsupported field definition");
}
export function compileRecordSchema(namespace,definitions,rules=[]){
  if(!/^[a-z][a-z0-9-]{2,63}$/.test(namespace)||
    !Array.isArray(definitions)||definitions.length<1||
    definitions.length>128||!Array.isArray(rules)||rules.length>64)
    throw Error("Invalid capability schema");
  const fields=new Map();
  for(const def of definitions){
    if(!plain(def)||!(/^[a-z][a-zA-Z0-9]{1,63}$/).test(def.name)||
      fields.has(def.name)||!["integer","decimal","text","flag","enum","tags","timestamp"].includes(def.kind))
      throw Error("Malformed or duplicate field definition");
    const bounded=safeJson(def);
    if(typeof bounded.required!=="boolean")throw Error("Required field flag missing");
    if(["integer","decimal","text"].includes(def.kind) &&
      (!Number.isFinite(def.min)||!Number.isFinite(def.max)||def.min>def.max))
      throw Error("Invalid field bounds");
    if(def.kind==="enum"&&(!Array.isArray(def.allowed)||def.allowed.length<1||
      def.allowed.length>64||new Set(def.allowed).size!==def.allowed.length))
      throw Error("Invalid enumeration");
    if(def.kind==="tags"&&(!Number.isSafeInteger(def.max)||def.max<0||def.max>256))
      throw Error("Invalid tags bound");
    fields.set(def.name,bounded);
  }
  for(const rule of rules){
    if(!plain(rule)||!["lte","gte","requires","excludes","one-of","equals"].includes(rule.kind)||
      !fields.has(rule.left)||(!["one-of"].includes(rule.kind)&&
      rule.right!==undefined&&!fields.has(rule.right)))
      throw Error("Invalid cross-field rule");
  }
  const entries=[...fields.values()].sort((a,b)=>a.name.localeCompare(b.name));
  const normalizedRules=safeJson(rules);
  return Object.freeze({namespace,entries,rules:normalizedRules,
    digest:hash({namespace,entries,rules:normalizedRules})});
}
export function validateRecord(schema,raw){
  if(!plain(raw))throw Error("Expected plain capability record");
  const keys=new Set(schema.entries.map(field=>field.name));
  const problems=[];
  for(const key of Object.keys(raw))if(!keys.has(key))problems.push({field:key,reason:"unknown"});
  const record={};
  for(const def of schema.entries){
    const outcome=validateField(def,own(raw,def.name)?raw[def.name]:undefined);
    if(!outcome.ok)problems.push({field:def.name,reason:outcome.reason});
    else record[def.name]=outcome.normalized;
  }
  if(problems.length===0)for(const rule of schema.rules){
    const a=record[rule.left],b=rule.right===undefined?undefined:record[rule.right];
    let ok=true;
    if(rule.kind==="lte")ok=a===null||b===null||a<=b;
    if(rule.kind==="gte")ok=a===null||b===null||a>=b;
    if(rule.kind==="requires")ok=!a||Boolean(b);
    if(rule.kind==="excludes")ok=!a||!b;
    if(rule.kind==="equals")ok=a===null||b===null||a===b;
    if(rule.kind==="one-of")ok=a===null||(rule.allowed||[]).includes(a);
    if(!ok)problems.push({field:rule.left,reason:"cross-field:"+rule.kind});
  }
  return {ok:problems.length===0,namespace:schema.namespace,
    schemaDigest:schema.digest,record:problems.length===0?record:null,problems};
}
export function fingerprintRecord(schema,raw){
  const checked=validateRecord(schema,raw);
  if(!checked.ok)throw Error("Cannot fingerprint invalid capability record");
  return hash({namespace:schema.namespace,digest:schema.digest,record:checked.record});
}
export function diffRecords(schema,before,after){
  const a=validateRecord(schema,before),b=validateRecord(schema,after);
  if(!a.ok||!b.ok)throw Error("Invalid records for change comparison");
  const changes=[];
  for(const field of schema.entries){
    const left=a.record[field.name],right=b.record[field.name];
    if(JSON.stringify(left)!==JSON.stringify(right))changes.push({
      field:field.name,before:left,after:right,kind:field.kind});
  }
  return {namespace:schema.namespace,before:fingerprintRecord(schema,before),
    after:fingerprintRecord(schema,after),changes};
}
