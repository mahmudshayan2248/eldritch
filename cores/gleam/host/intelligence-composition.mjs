// Typed, compositional AST synthesis for numeric and textual programs.
import { parse } from 'acorn';
import { generate } from 'astring';
const numericFilters={
  all:'true',positive:'value > 0',negative:'value < 0',
  even:'Number.isInteger(value) && value % 2 === 0',
  odd:'Number.isInteger(value) && value % 2 !== 0',nonzero:'value !== 0',
};
const numericMaps={
  identity:'value',absolute:'Math.abs(value)',square:'value ** 2',
  double:'value * 2',increment:'value + 1',negate:'-value',
};
const numericTerminals={
  sum:'result.reduce((sum, value) => sum + value, 0)',
  count:'result.length',
  min:'result.length ? Math.min(...result) : null',
  max:'result.length ? Math.max(...result) : null',
  sorted:'result.sort((a, b) => a - b)',
  average:'result.length ? result.reduce((sum, value) => sum + value, 0) / result.length : null',
};
const textFilters={
  all:'true',nonempty:'value.length > 0',
  'contains-a':"value.includes('a')",
  'prefix-a':"value.startsWith('a')",
  'length-three':'value.length >= 3',
  'suffix-s':"value.endsWith('s')",
};
const textMaps={
  identity:'value',lowercase:'value.toLowerCase()',
  uppercase:'value.toUpperCase()',trim:'value.trim()',
  reverse:"Array.from(value).reverse().join('')",
};
const textTerminals={
  count:'result.length',
  sorted:'result.sort()',
  joined:"result.join('|')",
  first:'result.length ? result[0] : null',
  last:'result.length ? result[result.length - 1] : null',
};
export function synthesizeComposition(contract) {
  const numeric=contract?.domain==='number-array';
  const textual=contract?.domain==='string-array';
  const filters=numeric?numericFilters:textFilters;
  const maps=numeric?numericMaps:textMaps;
  const terminals=numeric?numericTerminals:textTerminals;
  if((!numeric&&!textual)||!Object.hasOwn(filters,contract.filter)||
    !Object.hasOwn(maps,contract.map)||
    !Object.hasOwn(terminals,contract.terminal)||
    typeof contract.distinct!=='boolean')throw Error('Invalid composition contract');
  const source=
    'export function transform(values) {\n'+
    '  const result = [];\n'+
    '  for (const value of values) {\n'+
    (numeric?'    if (typeof value !== "number" || !Number.isFinite(value)) continue;\n':
      '    if (typeof value !== "string") continue;\n')+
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
    operators:[contract.domain,contract.filter,contract.map,
      ...(contract.distinct?['distinct']:[]),contract.terminal]}};
}
