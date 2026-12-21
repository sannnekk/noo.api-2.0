require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') })
import fs from 'fs'
import { AiPromptGenerator } from '@modules/Shpuntik/Services/AiPromptGenerator'
import { AiInteractor } from '@modules/Shpuntik/Services/AiInteractor'
import { AiResponseParser } from '@modules/Shpuntik/Services/AiResponseParser'
import { TASK_CRITERIA } from '@modules/Shpuntik/Criteria/TaskCriteria'

const [inFile, outFile] = process.argv.slice(2)
const res = JSON.parse(fs.readFileSync(inFile, 'utf8'))
const failed = res.filter((r: any) => (r.aiComment || '').includes('не смог проверить') || (r.httpStatus === 400 && r.type !== 'dictation'))
const gen = new AiPromptGenerator(), ai = new AiInteractor(), parser = new AiResponseParser()
const out: any[] = []
let i = 0
async function worker() {
  while (i < failed.length) {
    const r = failed[i++]
    const crit = TASK_CRITERIA[r.type as 'essay'] ?? []
    const prompt = gen.generateCheckPrompt(
      { content: JSON.parse(r.taskContent), highestScore: r.maxScore, checkHint: r.checkHint ? JSON.parse(r.checkHint) : null, solveHint: null } as any,
      JSON.parse(r.answer), crit)
    const t = Date.now()
    let raw = '', err = ''
    try { raw = await ai.sendRequest(prompt) } catch (e: any) { err = `${e?.constructor?.name} ${e?.kind ?? ''}: ${e?.message}` }
    const parsed = raw ? parser.parseTaskCheckResponse(raw, r.maxScore, crit) : null
    const o = { answerId: r.answerId, type: r.type, images: prompt.user.length - 1, promptChars: (prompt.user[0] as any).text.length, sec: (Date.now() - t) / 1000, err, parseStatus: parsed?.status, raw: raw.slice(0, 1500) }
    console.log(JSON.stringify({ ...o, raw: raw.slice(0, 200) }))
    out.push(o)
  }
}
Promise.all(Array.from({ length: 6 }, worker)).then(() => fs.writeFileSync(outFile, JSON.stringify(out, null, 1)))
