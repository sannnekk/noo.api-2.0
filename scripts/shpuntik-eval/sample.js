// Builds a stratified sample of human-checked answers for non-word tasks.
const { createRequire } = require('module')
const req = createRequire(require('path').resolve(__dirname, '../../package.json'))
const mysql = req('mysql2/promise')
const fs = require('fs')
const env = req('dotenv').parse(fs.readFileSync(require('path').resolve(__dirname, '../../.env')))

const N_TEXT_TASKS = Number(process.env.N_TEXT_TASKS || 90)
const N_ESSAYS = Number(process.env.N_ESSAYS || 20)
const OUT = process.argv[2]

async function main() {
  const db = await mysql.createConnection({
    host: '127.0.0.1', user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
  })

  const pickAnswers = async (taskIds, perTask) => {
    const rows = []
    for (const taskId of taskIds) {
      const [r] = await db.query(
        `select a.id answerId, a.assignedWorkId, a.taskId, a.content answer,
                c.content humanComment, c.score humanScore, c.detailed_score humanDetailed
           from assigned_work_answer a
           join assigned_work aw on aw.id = a.assignedWorkId
           join assigned_work_comment c on c.assignedWorkId = aw.id and c.taskId = a.taskId
          where a.taskId = ?
            and aw.checked_at is not null
            and aw.check_status in ('checked-in-deadline','checked-after-deadline')
            and a.content is not null and length(a.content) > 30
          order by rand() limit ?`,
        [taskId, perTask]
      )
      rows.push(...r)
    }
    return rows
  }

  // text tasks: random, but only those that are actually used & have max score >= 1
  const [textTasks] = await db.query(
    `select id from work_task where type='text' and highest_score >= 1 order by rand() limit ?`,
    [N_TEXT_TASKS * 4]
  )
  let text = []
  for (const t of textTasks) {
    if (text.length >= N_TEXT_TASKS) break
    const r = await pickAnswers([t.id], 1)
    text.push(...r)
  }

  const [essayTasks] = await db.query(`select id from work_task where type='essay' order by rand() limit 40`)
  let essays = []
  for (const t of essayTasks) {
    if (essays.length >= N_ESSAYS) break
    essays.push(...(await pickAnswers([t.id], 1)))
  }

  const [other] = await db.query(`select id from work_task where type in ('final-essay','dictation')`)
  const others = await pickAnswers(other.map((o) => o.id), 2)

  const all = [...text, ...essays, ...others]
  fs.writeFileSync(OUT, JSON.stringify(all, null, 1))
  console.log(`text=${text.length} essay=${essays.length} other=${others.length}`)
  await db.end()
}

main().catch((e) => { console.error(e); process.exit(1) })
