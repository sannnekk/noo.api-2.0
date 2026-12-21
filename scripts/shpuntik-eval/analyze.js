// Computes agreement metrics between human mentors and Shpuntik, writes metrics.json + cases.md
const fs = require('fs')
const [, , IN, OUTDIR] = process.argv
const res = JSON.parse(fs.readFileSync(IN, 'utf8'))

const txt = (d) => {
  if (!d) return ''
  try {
    const j = typeof d === 'string' ? JSON.parse(d) : d
    return (j.ops || []).map((o) => typeof o.insert === 'string' ? o.insert
      : o.insert?.image ? '[img]' : o.insert?.formula ? `$${o.insert.formula}$` : '').join('')
  } catch { return String(d) }
}
const hasImg = (d) => typeof d === 'string' && d.includes('"image"')

const isJunk = (r) => /Lorem ipsum|щшрщшр/.test(txt(r.answer))
const junk = res.filter(isJunk)
const ok = res.filter((r) => !isJunk(r) && r.httpStatus === 204 && r.aiScore !== null && !txt(r.aiComment).startsWith('НОО.Шпунтик не смог'))
const failed = res.filter((r) => !ok.includes(r) && !isJunk(r))

function stats(rows) {
  if (!rows.length) return null
  const d = rows.map((r) => r.aiScore - r.humanScore)
  const nd = rows.map((r) => (r.aiScore - r.humanScore) / (r.maxScore || 1))
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length
  return {
    n: rows.length,
    exact: +(rows.filter((r, i) => d[i] === 0).length / rows.length).toFixed(3),
    within1: +(rows.filter((r, i) => Math.abs(d[i]) <= 1).length / rows.length).toFixed(3),
    mae: +mean(d.map(Math.abs)).toFixed(2),
    normMae: +mean(nd.map(Math.abs)).toFixed(3),
    bias: +mean(d).toFixed(2),
    over: rows.filter((r, i) => d[i] > 0).length,
    under: rows.filter((r, i) => d[i] < 0).length,
    avgHumanPct: +mean(rows.map((r) => r.humanScore / (r.maxScore || 1))).toFixed(3),
    avgAiPct: +mean(rows.map((r) => r.aiScore / (r.maxScore || 1))).toFixed(3),
    // pass/fail agreement for 1-point tasks
  }
}

const group = (key) => {
  const g = {}
  for (const r of ok) (g[key(r)] ??= []).push(r)
  return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, stats(v)]))
}

const metrics = {
  total: res.length,
  junkExcluded: junk.length,
  succeeded: ok.length,
  failedByType: failed.reduce((a, f) => ((a[f.type] = (a[f.type] || 0) + 1), a), {}),
  failedList: failed.map((f) => ({ type: f.type, http: f.httpStatus, body: f.httpBody, err: f.error, comment: txt(f.aiComment).slice(0, 200) })),
  latency: { avgSec: +(res.reduce((a, r) => a + r.ms, 0) / res.length / 1000).toFixed(1), maxSec: Math.max(...res.map((r) => r.ms)) / 1000 },
  overall: stats(ok),
  byType: group((r) => r.type),
  textByMax: group((r) => r.type !== 'text' ? 'n/a' : r.maxScore === 1 ? '1' : r.maxScore === 2 ? '2' : r.maxScore <= 4 ? '3-4' : '5+'),
  textByHint: group((r) => r.type !== 'text' ? 'n/a' : txt(r.checkHint).trim().length > 20 ? 'with check hint' : 'no check hint'),
  byAnswerImage: group((r) => hasImg(r.answer) ? 'answer has image' : 'text-only answer'),
  byTaskImage: group((r) => hasImg(r.taskContent) || hasImg(r.checkHint) ? 'task/hint has image' : 'no image in task'),
}

// confusion for 1-point text tasks
const one = ok.filter((r) => r.type === 'text' && r.maxScore === 1)
metrics.binaryTasks = {
  n: one.length,
  tp: one.filter((r) => r.humanScore === 1 && r.aiScore === 1).length,
  tn: one.filter((r) => r.humanScore === 0 && r.aiScore === 0).length,
  falsePass: one.filter((r) => r.humanScore === 0 && r.aiScore === 1).length,
  falseFail: one.filter((r) => r.humanScore === 1 && r.aiScore === 0).length,
}

// essay per-criterion
const crit = {}
for (const r of ok.filter((r) => r.humanDetailed && r.aiDetailed)) {
  let h, a
  try { h = JSON.parse(r.humanDetailed); a = JSON.parse(r.aiDetailed) } catch { continue }
  if (typeof h === 'string') h = JSON.parse(h)
  if (typeof a === 'string') a = JSON.parse(a)
  for (const k of Object.keys(a)) {
    if (h[k] === undefined) continue
    const c = (crit[`${r.type}:${k}`] ??= { n: 0, exact: 0, absSum: 0, biasSum: 0 })
    c.n++; c.exact += +(h[k] === a[k]); c.absSum += Math.abs(a[k] - h[k]); c.biasSum += a[k] - h[k]
  }
}
metrics.criteria = Object.fromEntries(Object.entries(crit).map(([k, c]) => [k, { n: c.n, exact: +(c.exact / c.n).toFixed(2), mae: +(c.absSum / c.n).toFixed(2), bias: +(c.biasSum / c.n).toFixed(2) }]))

fs.writeFileSync(`${OUTDIR}/metrics.json`, JSON.stringify(metrics, null, 2))

// cases file, worst normalized disagreement first
const cases = [...ok].sort((x, y) => Math.abs(y.aiScore - y.humanScore) / y.maxScore - Math.abs(x.aiScore - x.humanScore) / x.maxScore)
let md = ''
for (const r of cases) {
  md += `\n\n=========== ${r.type} | max ${r.maxScore} | human ${r.humanScore} | ai ${r.aiScore} | answer ${r.answerId}\n`
  md += `--- TASK:\n${txt(r.taskContent).slice(0, 1500)}\n--- CHECK HINT:\n${txt(r.checkHint).slice(0, 1500)}\n`
  md += `--- ANSWER:\n${txt(r.answer).slice(0, r.type === 'text' ? 1500 : 600)}\n`
  md += `--- HUMAN (${r.humanDetailed || ''}):\n${txt(r.humanComment).slice(0, 1200)}\n--- AI (${r.aiDetailed || ''}):\n${txt(r.aiComment).slice(0, 1500)}\n`
}
fs.writeFileSync(`${OUTDIR}/cases.md`, md)
console.log(JSON.stringify(metrics, null, 2))
