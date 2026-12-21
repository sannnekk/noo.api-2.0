import { Repository } from '../../Core/Data/Repository.js';
import { AssignedWorkCommentModel } from '../../AssignedWorks/Data/Relations/AssignedWorkCommentModel.js';
/** How many candidates are loaded from the db to pick the examples from */
const CANDIDATES_LIMIT = 40;
/**
 * Loads answers to a task that were checked by mentors, to be used as few-shot examples for Shpuntik
 */
export class MentorCheckExampleRepository extends Repository {
    constructor() {
        super(AssignedWorkCommentModel);
    }
    /**
     * @param taskId task to load the examples for
     * @param exclude answers of this student and answers identical to this one are skipped
     * @param limit how many examples to return
     * @param maxChars max length of the answer and of the comment (raw json), longer ones are skipped
     */
    async findExamples(taskId, exclude, limit, maxChars) {
        if (limit <= 0) {
            return [];
        }
        const rows = await this.repository.query(`select a.content as answer, c.content as comment, c.score as score, c.detailed_score as detailedScore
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
        limit ${CANDIDATES_LIMIT}`, [taskId, exclude.studentId, exclude.studentId, maxChars, maxChars]);
        const excludedAnswer = this.normalize(this.plainText(exclude.answer));
        const candidates = rows
            .map((row) => this.toExample(row))
            .filter((example) => !!example &&
            this.normalize(this.plainText(example.answer)) !== excludedAnswer);
        return this.pickDiverse(candidates, limit);
    }
    /**
     * Picks examples with scores as different as possible: max, min, then the middle ones
     */
    pickDiverse(candidates, limit) {
        const byScore = new Map();
        for (const candidate of candidates) {
            if (!byScore.has(candidate.score)) {
                byScore.set(candidate.score, candidate);
            }
        }
        const scores = [...byScore.keys()].sort((a, b) => b - a);
        const order = [];
        while (scores.length) {
            order.push(scores.shift());
            if (scores.length) {
                order.push(scores.pop());
            }
        }
        const picked = order.map((score) => byScore.get(score)).slice(0, limit);
        // not enough different scores: fill up with the remaining candidates
        for (const candidate of candidates) {
            if (picked.length >= limit) {
                break;
            }
            if (!picked.includes(candidate)) {
                picked.push(candidate);
            }
        }
        return picked;
    }
    toExample(row) {
        const answer = this.parseJson(row.answer);
        const comment = this.parseJson(row.comment);
        if (!answer?.ops || !comment?.ops || !this.plainText(comment).trim()) {
            return null;
        }
        let detailedScore = this.parseJson(row.detailedScore);
        // some rows are double encoded
        if (typeof detailedScore === 'string') {
            detailedScore = this.parseJson(detailedScore);
        }
        return {
            answer,
            comment,
            score: Number(row.score),
            detailedScore: detailedScore &&
                typeof detailedScore === 'object' &&
                Object.keys(detailedScore).length
                ? detailedScore
                : null,
        };
    }
    parseJson(value) {
        if (value === null || value === undefined) {
            return null;
        }
        if (typeof value !== 'string') {
            return value;
        }
        try {
            return JSON.parse(value);
        }
        catch {
            return null;
        }
    }
    plainText(delta) {
        return (delta?.ops ?? [])
            .map((op) => (typeof op.insert === 'string' ? op.insert : ''))
            .join('');
    }
    normalize(text) {
        return text.toLowerCase().replace(/\s+/g, ' ').trim();
    }
}
