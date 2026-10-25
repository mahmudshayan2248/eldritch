// Trusted JSON bridge for ELDRITCH's generated backward-chaining engine.
// The experiment environment grants no network or writable filesystem.
import { readFileSync } from 'node:fs';
import { proveGoal } from './candidate.mjs';
const {facts,rules,goal,options}=JSON.parse(readFileSync(
  new URL('./input.json',import.meta.url),'utf8'));
const result=proveGoal(facts,rules,goal,options);
console.log(JSON.stringify(result));
