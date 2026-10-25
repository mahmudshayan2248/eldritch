// Independent string-domain grammar for new compositional software capabilities.
import { createHash } from 'node:crypto';
const FILTERS=['all','nonempty','contains-a','prefix-a','length-three','suffix-s'];
const MAPS=['identity','lowercase','uppercase','trim','reverse'];
const TERMINALS=['count','sorted','joined','first','last'];
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function interpretTextCapability(contract,values) {
  if(!contract||contract.domain!=='string-array'||!Array.isArray(values)||
    !FILTERS.includes(contract.filter)||!MAPS.includes(contract.map)||
    !TERMINALS.includes(contract.terminal)||typeof contract.distinct!=='boolean')
    throw Error('Invalid text capability contract');
  const matches=value=>{
    switch(contract.filter){
      case 'nonempty':return value.length>0;
      case 'contains-a':return value.includes('a');
      case 'prefix-a':return value.startsWith('a');
      case 'length-three':return value.length>=3;
      case 'suffix-s':return value.endsWith('s');
      default:return true;
    }
  };
  const transform=value=>{
    switch(contract.map){
      case 'lowercase':return value.toLowerCase();
      case 'uppercase':return value.toUpperCase();
      case 'trim':return value.trim();
      case 'reverse':return Array.from(value).reverse().join('');
      default:return value;
    }
  };
  const output=[];
  for(const value of values){
    if(typeof value!=='string'||!matches(value))continue;
    const mapped=transform(value);
    if(!contract.distinct||!output.includes(mapped))output.push(mapped);
  }
  switch(contract.terminal){
    case 'count':return output.length;
    case 'sorted':return [...output].sort();
    case 'joined':return output.join('|');
    case 'first':return output.length?output[0]:null;
    case 'last':return output.length?output.at(-1):null;
    default:throw Error('Invalid text terminal');
  }
}
export function textCapabilityFixtures(){
  const cases=[[],[''],['A'],['a'],['abc','ABC','abc'],
    ['apple','zebra','bananas','sea',''],
    [' AX ','ax','ax '],['S','s',' sea ','s'],['a','b','c'],
    ['HELLO','Hello','hello'],['  ','',' '],['é','ß','A','a'],
    ['xy','xyz','xx','yyy'],['strings','sound','s','a']];
  let seed=0x17e571;
  const tokens=['a','B','cat','CAT','sea','s','axes','  x ','','yellow','abc','aBC'];
  for(let i=0;i<60;i++){
    const values=[];
    for(let j=0;j<(i%18);j++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      values.push(tokens[seed%tokens.length]);
    }
    cases.push(values);
  }
  return cases;
}
export function discoverTextCapabilityObjectives({accepted=new Set(),exhausted=new Set(),limit=96}={}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>200)throw Error('Invalid text discovery budget');
  const fixtures=textCapabilityFixtures(),signatures=new Set(),found=[];
  for(const terminal of TERMINALS)for(const filter of FILTERS)
    for(const map of MAPS)for(const distinct of [false,true]){
      const contract={domain:'string-array',filter,map,distinct,terminal};
      const signature=digest(fixtures.map(values=>interpretTextCapability(contract,values)));
      if(signatures.has(signature))continue;
      signatures.add(signature);
      const id='text-'+digest(contract).slice(0,20);
      if(accepted.has(id)||exhausted.has(id))continue;
      found.push({id,kind:'composed',problem:'Synthesize a missing string sequence capability',
        benefit:4,baseline:null,strategies:['compose-ast'],contract,
        discovery:{method:'typed-grammar',signature,fixtureCount:fixtures.length}});
      if(found.length>=limit)return found;
    }
  return found;
}
