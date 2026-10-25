// Verify candidate source behavior against the decision-ranking oracle.
// This evaluator interprets only two known comparator expressions; it never
// executes arbitrary generated JavaScript.
const LOCALE = 'a.id.localeCompare(b.id,"en")';
const LEXICAL = '(a.id < b.id ? -1 : a.id > b.id ? 1 : 0)';
const IDS = ["a","A","a2","a10","é","e","ä","z","Z","x:1","x:2","a-1","a_1"];
const sign = x => Math.sign(x);
export function verifyDecisionSource(baseline, candidate) {
  if (typeof baseline !== "string" || typeof candidate !== "string" ||
      baseline.split(LOCALE).length !== 2)
    throw Error("Unrecognized decision baseline");
  const expectedLexical = baseline.replace(LOCALE, LEXICAL);
  const commentOnly = candidate.replace(/^(?:\/\/[^\n]*\n)+/, "") === baseline;
  if (candidate !== baseline && !commentOnly && candidate !== expectedLexical)
    return {verified:false,equivalent:false,reason:"unrecognized_transformation",
      cases:0,failures:[]};
  const isLexical = candidate === expectedLexical && candidate !== baseline;
  const failures = [];
  for (const a of IDS) for (const b of IDS) {
    const expected = sign(a.localeCompare(b,"en"));
    const actual = isLexical ? sign(a < b ? -1 : a > b ? 1 : 0) : expected;
    if (expected !== actual && failures.length < 16)
      failures.push({a,b,expected,actual});
  }
  return {verified:true,equivalent:failures.length===0,
    reason:failures.length?"ordering_semantics_changed":"matched_oracle",
    cases:IDS.length**2,failures};
}
