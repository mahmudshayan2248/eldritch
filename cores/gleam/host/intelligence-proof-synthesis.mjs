// Phase 28: bounded synthesis of a goal-directed proof engine.
// A deterministic AST compiler turns a constrained proof strategy into a
// standalone module; independent verification happens outside the candidate.
import { parse } from 'acorn';
import { generate } from 'astring';
export const proofStrategies=Object.freeze(['indexed','scanning']);
export function synthesizeBackwardChainer({strategy='indexed'}={}) {
  if(!proofStrategies.includes(strategy))throw Error('Unsupported proof synthesis strategy');
  const source=String.raw