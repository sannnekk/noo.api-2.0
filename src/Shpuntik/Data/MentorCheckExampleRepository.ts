import { Repository } from '@modules/Core/Data/Repository'
import { AssignedWorkCommentModel } from '@modules/AssignedWorks/Data/Relations/AssignedWorkCommentModel'
import type { AssignedWorkComment } from '@modules/AssignedWorks/Data/Relations/AssignedWorkComment'
import type { DeltaContentType } from '@modules/Core/Data/DeltaContentType'
import type { MentorCheckExample } from '../Services/AiPromptGenerator'

interface ExampleRow {
  answer: string
  comment: string
  score: number
  detailedScore: string | null
}

/** How many candidates are loaded from the db to pick the examples from */
const CANDIDATES_LIMIT = 40

/**
 * Loads answers to a task that were checked by mentors, to be used as few-shot examples for Shpuntik
 */
export class MentorCheckExampleRepository extends Repository<AssignedWorkComment> {
  constructor() {
    super(AssignedWorkCommentModel)
  }

  /**
   * @param taskId task to load the examples for
   * @param exclude answers of this student and answers identical to this one are skipped
   * @param limit how many examples to return
   * @param maxChars max length of the answer and of the comment (raw json), longer ones are skipped
   */
  public async findExamples(
    taskId: string,
    exclude: { studentId: string | null; answer: DeltaContentType },
    limit: number,
    maxChars: number
  ): Promise<MentorCheckExample[]> {
    if (limit <= 0) {
      return []
    }

    const rows: ExampleRow[] = await this.repository.query(
      `select a.content as answer, c.content as comment, c.score as score, c.detailed_score as detailedScore
         from assigned_work_comment c
         join assigned_work aw on aw.id = c.assignedWorkId
         join assigned_work_answer a on a.assignedWorkId = aw.id and a.taskId = c.taskId
        where c.taskId = ?
          and aw.checked_at is not null
          and aw.check_status in ('checked-in-deadline', 'checked-after-deadline')
          and (? is null or aw.studentId is null or aw.studentId <> ?)
          and length(c.content) between 80 and ?
          and length(a.content) between 30 and ?
          and c.content not like '%"image"%'
          and a.content not like '%"image"%'
        order by aw.checked_at desc
        limit ${CANDIDATES_LIMIT}`,
      [taskId, exclude.studentId, exclude.studentId, maxChars, maxChars]
    )

    const excludedAnswer = this.normalize(this.plainText(exclude.answer))

    const candidates = rows
      .map((row) => this.toExample(row))
      .filter(
        (example): example is MentorCheckExample =>
          !!example &&
          this.normalize(this.plainText(example.answer)) !== excludedAnswer
      )

    return this.pickDiverse(candidates, limit)
  }

  /**
   * Picks examples with scores as different as possible: max, min, then the middle ones
   */
  private pickDiverse(
    candidates: MentorCheckExample[],
    limit: number
  ): MentorCheckExample[] {
    const byScore = new Map<number, MentorCheckExample>()

    for (const candidate of candidates) {
      if (!byScore.has(candidate.score)) {
        byScore.set(candidate.score, candidate)
      }
    }

    const scores = [...byScore.keys()].sort((a, b) => b - a)
    const order: number[] = []

    while (scores.length) {
      order.push(scores.shift()!)

      if (scores.length) {
        order.push(scores.pop()!)
      }
    }

    const picked = order.map((score) => byScore.get(score)!).slice(0, limit)

    // not enough different scores: fill up with the remaining candidates
    for (const candidate of candidates) {
      if (picked.length >= limit) {
        break
      }

      if (!picked.includes(candidate)) {
        picked.push(candidate)
      }
    }

    return picked
  }

  private toExample(row: ExampleRow): MentorCheckExample | null {
    const answer = this.parseJson<DeltaContentType>(row.answer)
    const comment = this.parseJson<DeltaContentType>(row.comment)

    if (!answer?.ops || !comment?.ops || !this.plainText(comment).trim()) {
      return null
    }

    let detailedScore = this.parseJson<any>(row.detailedScore)

    // some rows are double encoded
    if (typeof detailedScore === 'string') {
      detailedScore = this.parseJson<any>(detailedScore)
    }

    return {
      answer,
      comment,
      score: Number(row.score),
      detailedScore:
        detailedScore &&
        typeof detailedScore === 'object' &&
        Object.keys(detailedScore).length
          ? detailedScore
          : null,
    }
  }

  private parseJson<T>(value: unknown): T | null {
    if (value === null || value === undefined) {
      return null
    }

    if (typeof value !== 'string') {
      return value as T
    }

    try {
      return JSON.parse(value) as T
    } catch {
      return null
    }
  }

  private plainText(delta: DeltaContentType | null | undefined): string {
    return (delta?.ops ?? [])
      .map((op) => (typeof op.insert === 'string' ? op.insert : ''))
      .join('')
  }

  private normalize(text: string): string {
    return text.toLowerCase().replace(/\s+/g, ' ').trim()
  }
}
