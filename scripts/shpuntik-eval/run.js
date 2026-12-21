// For each sampled answer: create a temporary unchecked clone of the assigned work
// (only with that one answer), call POST /shpuntik/check/:workId/:taskId on localhost:3000,
// read the AI comment and delete the clone. Original data is never modified.
const { createRequire } = require('module')
const crypto = require('crypto')
const req = createRequire(require('path').resolve(__dirname, '../../package.json'))
const mysql = req('mysql2/promise')
const fs = require('fs')
const env = req('dotenv').parse(fs.readFileSync(require('path').resolve(__dirname, '../../.env')))

const [, , SAMPLE, OUT] = process.argv
const API = 'http://localhost:3000'
const UA = 'shpuntik-eval'
const CONCURRENCY = Number(process.env.CONCURRENCY || 5)
const LIMIT_OTHER = 6
// ULIDs with timestamp 0 -> start with '0000000000', easy to find & clean up
const { ulid } = req('ulidx')
const PREFIX = '0000000000'
const rid = () => ulid(0)

async function login() {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ usernameOrEmail: process.env.EVAL_USER, password: process.env.EVAL_PASSWORD }),
  })
  const j = await r.json()
  if (!j?.data?.token) throw new Error('login failed: ' + JSON.stringify(j).slice(0, 300))
  return j.data.token
}

async function cleanup(db, id) {
  await db.query(`delete from assigned_work_comment where assignedWorkId = ?`, [id])
  await db.query(`delete from assigned_work_answer where assignedWorkId = ?`, [id])
  await db.query(`delete from assigned_work_mentors_user where assignedWorkId = ?`, [id])
  await db.query(`delete from assigned_work where id = ?`, [id])
}

async function runOne(pool, token, item) {
  const db = await pool.getConnection()
  const cloneId = rid()
  const started = Date.now()
  try {
    await db.query(
      `insert into assigned_work (id, slug, solve_status, check_status, solved_at, checked_at, score, max_score,
                                  studentId, workId, filtered_out_task_ids)
       select ?, ?, 'made-in-deadline', 'not-checked', coalesce(solved_at, now()), null, null, max_score,
              studentId, workId, json_array()
         from assigned_work where id = ?`,
      [cloneId, cloneId.toLowerCase(), item.assignedWorkId]
    )
    await db.query(
      `insert into assigned_work_answer (id, slug, word, taskId, assignedWorkId, content, is_submitted)
       select ?, ?, word, taskId, ?, content, is_submitted from assigned_work_answer where id = ?`,
      [rid(), rid().toLowerCase(), cloneId, item.answerId]
    )

    const r = await fetch(`${API}/shpuntik/check/${cloneId}/${item.taskId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': UA, 'Content-Type': 'application/json' },
      body: '{}',
    })
    const body = await r.text()
    const [[c]] = await db.query(
      `select content, score, detailed_score from assigned_work_comment where assignedWorkId = ? and taskId = ?`,
      [cloneId, item.taskId]
    )
    return {
      ...item,
      httpStatus: r.status,
      httpBody: r.status === 200 ? undefined : body.slice(0, 500),
      aiComment: c?.content ?? null,
      aiScore: c ? Number(c.score) : null,
      aiDetailed: c?.detailed_score ?? null,
      ms: Date.now() - started,
    }
  } catch (e) {
    return { ...item, error: String(e?.message || e), ms: Date.now() - started }
  } finally {
    await cleanup(db, cloneId).catch((e) => console.error('cleanup failed', cloneId, e.message))
    db.release()
  }
}

async function main() {
  const pool = mysql.createPool({
    host: '127.0.0.1', user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
    connectionLimit: CONCURRENCY + 2,
  })

  // leftovers from interrupted runs
  const [left] = await pool.query(`select id from assigned_work where id like '${PREFIX}%'`)
  for (const l of left) await cleanup(pool, l.id)

  let sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'))
  const ids = [...new Set(sample.map((s) => s.taskId))]
  const [tasks] = await pool.query(
    `select id, type, highest_score, content, check_hint, solve_hint, right_answer from work_task where id in (?)`,
    [ids]
  )
  const tmap = Object.fromEntries(tasks.map((t) => [t.id, t]))
  const counts = {}
  sample = sample.filter((s) => {
    const t = tmap[s.taskId]
    s.type = t.type
    s.maxScore = t.highest_score
    s.taskContent = t.content
    s.checkHint = t.check_hint
    s.solveHint = t.solve_hint
    if (t.type === 'final-essay' || t.type === 'dictation') {
      counts[t.type] = (counts[t.type] || 0) + 1
      return counts[t.type] <= LIMIT_OTHER
    }
    return true
  })
  if (process.env.ONLY) sample = sample.slice(0, Number(process.env.ONLY))

  const token = await login()
  const results = []
  let i = 0
  const worker = async () => {
    while (i < sample.length) {
      const item = sample[i++]
      const res = await runOne(pool, token, item)
      results.push(res)
      console.log(`[${results.length}/${sample.length}] ${item.type} max=${item.maxScore} human=${item.humanScore} ai=${res.aiScore} http=${res.httpStatus ?? res.error} ${res.ms}ms`)
      fs.writeFileSync(OUT, JSON.stringify(results, null, 1))
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  fs.writeFileSync(OUT, JSON.stringify(results, null, 1))
  await pool.end()
}

main().catch((e) => { console.error(e); process.exit(1) })
