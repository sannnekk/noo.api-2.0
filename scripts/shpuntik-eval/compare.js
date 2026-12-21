// Compares two runs on the answers that succeeded in both
const fs = require('fs')
const [, , A, B] = process.argv
const txt = (d) => { try { return (JSON.parse(d).ops || []).map((o) => typeof o.insert === 'string' ? o.insert : '').join('') } catch { return '' } }
const junk = (r) => /Lorem ipsum|щшрщшр/.test(txt(r.answer))
const okMap = (f) => new Map(JSON.parse(fs.readFileSync(f, 'utf8'))
  .filter((r) => !junk(r) && r.httpStatus === 204 && r.aiScore !== null && !txt(r.aiComment).includes('не смог проверить'))
  .map((r) => [r.answerId, r]))
const a = okMap(A), b = okMap(B)
const common = [...a.keys()].filter((k) => b.has(k))
const st = (rows) => {
  const d = rows.map((r) => r.aiScore - r.humanScore)
  const m = (x) => x.reduce((p, q) => p + q, 0) / (x.length || 1)
  return { n: rows.length, exact: +m(d.map((x) => +(x === 0))).toFixed(3), within1: +m(d.map((x) => +(Math.abs(x) <= 1))).toFixed(3), mae: +m(d.map(Math.abs)).toFixed(2), nmae: +m(rows.map((r, i) => Math.abs(d[i]) / r.maxScore)).toFixed(3), bias: +m(d).toFixed(2) }
}
const out = {}
for (const type of ['all', 'text', 'essay', 'final-essay']) {
  const ids = common.filter((k) => type === 'all' || a.get(k).type === type)
  out[type] = { before: st(ids.map((k) => a.get(k))), after: st(ids.map((k) => b.get(k))) }
}
console.log(JSON.stringify(out, null, 1))
