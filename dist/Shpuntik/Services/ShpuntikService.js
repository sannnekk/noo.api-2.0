import { AssignedWorkCommentModel } from '../../AssignedWorks/Data/Relations/AssignedWorkCommentModel.js';
import { AssignedWorkService } from '../../AssignedWorks/Services/AssignedWorkService.js';
import { isAutomaticallyCheckable } from '../../AssignedWorks/Utils/Task.js';
import { TaskCanNotBeCheckedByAiError } from '../Errors/TaskCanNotBeCheckedByAiError.js';
import { workAlreadyChecked, workAlreadyMade, } from '../../AssignedWorks/Utils/AssignedWork.js';
import { WorkIsNotSolvedYetError } from '../../AssignedWorks/Errors/WorkIsNotSolvedYetError.js';
import { WorkAlreadyCheckedError } from '../../AssignedWorks/Errors/WorkAlreadyCheckedError.js';
import { NotFoundError } from '../../Core/Errors/NotFoundError.js';
import { isDeltaEmpty, toDelta } from '../../Core/Utils/delta.js';
import { log } from '../../Core/Logs/Logger.js';
import { AiInteractor, AiRequestError } from './AiInteractor.js';
import { AiPromptGenerator } from './AiPromptGenerator.js';
import { MentorCheckExampleRepository } from '../Data/MentorCheckExampleRepository.js';
import { deltaToText } from '../Utils/delta.js';
import { CODE_PHRASE_MIN_SIMILARITY, extractReferencePhrase, isCodePhraseTask, phraseSimilarity, } from '../Utils/codePhrase.js';
import { AiResponseParser } from './AiResponseParser.js';
import { TASK_CRITERIA } from '../Criteria/TaskCriteria.js';
import { UserRepository } from '../../Users/Data/UserRepository.js';
import { WrongRoleError } from '../../Core/Errors/WrongRoleError.js';
import { UnauthorizedError } from '../../Core/Errors/UnauthorizedError.js';
import { isShpuntikAllowedMentorEmail } from '../Constants/ShpuntikMentors.js';
/**
 * Task types Shpuntik can not check: a dictation can not be checked without its original text
 */
const NOT_CHECKABLE_TASK_TYPES = ['dictation'];
/** Few-shot examples from mentors: [count, max raw length of an answer / comment] */
const EXAMPLES_DEFAULT = { limit: 3, maxChars: 4000 };
const EXAMPLES_WITH_CRITERIA = { limit: 1, maxChars: 12000 };
export class ShpuntikService {
    assignedWorkService;
    userRepository;
    aiInteractor;
    aiPromptGenerator;
    aiResponseParser;
    mentorCheckExampleRepository;
    constructor() {
        this.assignedWorkService = new AssignedWorkService();
        this.userRepository = new UserRepository();
        this.aiInteractor = new AiInteractor();
        this.aiPromptGenerator = new AiPromptGenerator();
        this.aiResponseParser = new AiResponseParser();
        this.mentorCheckExampleRepository = new MentorCheckExampleRepository();
    }
    /**
     * Teachers can always use Shpuntik.
     * Mentors can use it only if they are in the allowlist and the work is assigned to them.
     */
    async assertCanUse(credentials, workId) {
        if (credentials.role === 'teacher') {
            return;
        }
        if (credentials.role !== 'mentor') {
            throw new WrongRoleError();
        }
        const user = await this.userRepository.findOne({ id: credentials.userId });
        if (!user || !isShpuntikAllowedMentorEmail(user.email)) {
            throw new WrongRoleError();
        }
        const work = await this.assignedWorkService.getWorkById(workId, 'mentor');
        if (!work.mentorIds?.includes(credentials.userId)) {
            throw new UnauthorizedError();
        }
    }
    async checkTask(workId, taskId) {
        const work = await this.getCheckableWork(workId);
        const task = work.work.tasks.find((t) => t.id === taskId);
        if (!task) {
            throw new NotFoundError('Задание не найдено');
        }
        if (isAutomaticallyCheckable(task.type)) {
            throw new TaskCanNotBeCheckedByAiError('Это задание проверяется автоматически.');
        }
        if (NOT_CHECKABLE_TASK_TYPES.includes(task.type)) {
            throw new TaskCanNotBeCheckedByAiError('НОО.Шпунтик пока не умеет проверять задания этого типа.');
        }
        const comment = await this.checkTaskOfWork(work, task);
        if (!comment) {
            throw new TaskCanNotBeCheckedByAiError('Ответ на задание пустой или задание уже прокомментировано.');
        }
        await this.assignedWorkService.saveAiComments(work.id, [comment]);
    }
    async removeComment(workId, taskId) {
        const work = await this.getCheckableWork(workId);
        if (!work.work.tasks.some((t) => t.id === taskId)) {
            throw new NotFoundError('Задание не найдено');
        }
        await this.assignedWorkService.removeTaskComment(work.id, taskId);
    }
    async getCheckableWork(workId) {
        const work = await this.assignedWorkService.getWorkById(workId, 'teacher');
        if (!workAlreadyMade(work)) {
            throw new WorkIsNotSolvedYetError();
        }
        if (workAlreadyChecked(work)) {
            throw new WorkAlreadyCheckedError();
        }
        return work;
    }
    /**
     * Checks a single task with AI.
     * Returns the comment to save or null if the task should be skipped.
     */
    async checkTaskOfWork(work, task) {
        const answer = work.answers.find((a) => a.taskId === task.id);
        let comment = work.comments.find((c) => c.taskId === task.id);
        if (!answer?.content ||
            isDeltaEmpty(answer.content) ||
            !isDeltaEmpty(comment?.content)) {
            return null;
        }
        if (!comment) {
            comment = new AssignedWorkCommentModel({ taskId: task.id, score: 0 });
        }
        const codePhraseComment = this.checkCodePhrase(task, answer.content);
        if (codePhraseComment) {
            comment.content = codePhraseComment.content;
            comment.score = codePhraseComment.score;
            comment.detailedScore = null;
            return comment;
        }
        const criteria = TASK_CRITERIA[task.type] ?? [];
        const examples = await this.findExamples(work, task, answer.content, criteria.length > 0);
        const prompt = this.aiPromptGenerator.generateCheckPrompt(task, answer.content, criteria, examples);
        let aiResponse;
        try {
            aiResponse = await this.aiInteractor.sendRequest(prompt);
        }
        catch (error) {
            log('error', 'Shpuntik AI request failed', error?.message ?? error);
            throw new TaskCanNotBeCheckedByAiError(this.requestErrorMessage(error));
        }
        const parsed = this.aiResponseParser.parseTaskCheckResponse(aiResponse, task.highestScore, criteria);
        if (parsed.status === 'error') {
            log('error', 'Shpuntik AI response could not be parsed', aiResponse);
            throw new TaskCanNotBeCheckedByAiError('НОО.Шпунтик ответил в неверном формате. Попробуйте ещё раз.');
        }
        comment.content = parsed.feedback;
        comment.score = parsed.score;
        comment.detailedScore = parsed.detailedScore;
        return comment;
    }
    /**
     * Code phrases are checked without AI: if the answer is close enough to the reference
     * phrase from the check hint, the task gets the max score. Otherwise null is returned
     * and the task is checked by AI.
     */
    checkCodePhrase(task, answer) {
        if (!isCodePhraseTask(deltaToText(task.content, []))) {
            return null;
        }
        const hint = task.checkHint
            ? this.aiPromptGenerator.cleanHint(deltaToText(task.checkHint, []))
            : '';
        const reference = extractReferencePhrase(hint) || task.rightAnswer || '';
        if (!reference.trim()) {
            return null;
        }
        const similarity = phraseSimilarity(deltaToText(answer, []), reference);
        if (similarity < CODE_PHRASE_MIN_SIMILARITY) {
            return null;
        }
        return {
            content: toDelta(`1 ЭО - зачтён: кодовая фраза совпадает с эталоном (совпадение ${Math.round(similarity * 100)}%). Опечатки и пунктуация не учитываются.\nЗачтено 1 ЭО из 1, балл ${task.highestScore}.\n`),
            score: task.highestScore,
        };
    }
    async findExamples(work, task, answer, hasCriteria) {
        const { limit, maxChars } = hasCriteria
            ? EXAMPLES_WITH_CRITERIA
            : EXAMPLES_DEFAULT;
        try {
            return await this.mentorCheckExampleRepository.findExamples(task.id, { studentId: work.studentId ?? null, answer }, limit, maxChars);
        }
        catch (error) {
            // examples are optional, the task can be checked without them
            log('error', 'Shpuntik could not load examples', error?.message ?? error);
            return [];
        }
    }
    requestErrorMessage(error) {
        if (error instanceof AiRequestError) {
            switch (error.kind) {
                case 'timeout':
                    return 'НОО.Шпунтик не успел проверить задание вовремя. Попробуйте ещё раз.';
                case 'image':
                    return 'НОО.Шпунтик не смог загрузить изображение из задания или ответа.';
            }
        }
        return 'Не удалось связаться с НОО.Шпунтиком. Попробуйте ещё раз.';
    }
}
