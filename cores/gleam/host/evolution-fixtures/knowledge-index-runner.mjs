// A read-only input adapter for ELDRITCH's accepted knowledge-index module.
// No network, writable filesystem or host-side import is available.
import { readFileSync } from 'node:fs';
import { queryKnowledge } from './candidate.mjs';
const input=JSON.parse(readFileSync(new URL('./input.json',import.meta.url),'utf8'));
const result=queryKnowledge(input.facts,input.request);
console.log(JSON.stringify(result));
