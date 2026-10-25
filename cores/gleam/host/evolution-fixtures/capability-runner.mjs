// Trusted adapter. Executes the accepted candidate inside a restricted
// disposable Docker container, returning only its JSON-compatible result.
import { readFileSync } from 'node:fs';
import { transform } from './candidate.mjs';
const request=JSON.parse(readFileSync(new URL('./input.json',import.meta.url),'utf8'));
if(typeof request.id!=='string'||!Array.isArray(request.values))
  throw Error('Invalid bounded capability input');
const result=transform(request.values);
console.log(JSON.stringify({schema:1,objective:request.id,result}));
