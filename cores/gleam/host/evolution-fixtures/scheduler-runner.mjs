// Trusted JSON adapter for an already verified generated scheduling module.
// Mounted read-only in a networkless Docker container by ELDRITCH.
import { readFileSync } from 'node:fs';
import { scheduleObjectives } from './candidate.mjs';
const input=JSON.parse(readFileSync(new URL('./input.json',import.meta.url),'utf8'));
const result=scheduleObjectives(input.objectives,input.events,input.options);
console.log(JSON.stringify(result));
