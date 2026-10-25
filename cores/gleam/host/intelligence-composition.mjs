// Typed, combinatorial AST synthesis: constructs independently testable programs.
import { parse } from 'acorn';
import { generate } from 'astring';
const filters={
  all:'true',positive:'value > 0',negative:'value < 0',
  even:'Number.isInteger(value) && value % 2 === 0',
  odd:'Number.isInteger(value) && value % 2 !== 0',nonzero:'value !== 0',
};
const maps={
  identity:'value',absolute:'Math.abs(value)',square:'value ** 2',
  double:'value * 2',increment:'value + 1',negate:'-value',
};
const terminals={
  sum:'result.reduce((sum, value) => sum + value, 0)',
  count:'result.length',
  min:'result.length ? Math.min(...result) : null',
  max:'result.length ? Math.max(...result) : null',
  sorted:'result.sort((a, b) => a - b)',
  average:'result.length ? result.reduce((sum, value) => sum + value, 0) / result.length : null',
};
export function synthesizeComposition(contract) {
  if(!contract||contract.domain!=='number-array'||
    !Object.hasOwn(filters,contract.filter)||
    !Object.hasOwn(maps,contract.map)||
    !Object.hasOwn(terminals,contract.terminal)||
    typeof contract.distinct!=='boolean')
    throw Error('Invalid composition contract');
  const source=
    'export function transform(values) {\n'+
    '  const result = [];\n'+
    '  for (const value of values) {\n'+
    '    if (typeof value !== "number" || !Number.isFinite(value)) continue;\n'+
    '    if (!('+filters[contract.filter]+')) continue;\n'+
    '    result.push('+maps[contract.map]+');\n'+
    '  }\n'+
    (contract.distinct?'  const unique = Array.from(new Set(result));\n':'')+
    '  return '+(contract.distinct
      ? terminals[contract.terminal].replaceAll('result','unique')
      : terminals[contract.terminal])+';\n'+
    '}\n';
  const tree=parse(source,{ecmaVersion:2022,sourceType:'module'});
  return {source:generate(tree),transformation:{kind:'composed',
    strategy:'compose-ast',representation:'ESTree',
    operators:[contract.filter,contract.map,
      ...(contract.distinct?['distinct']:[]),contract.terminal]}};
}
