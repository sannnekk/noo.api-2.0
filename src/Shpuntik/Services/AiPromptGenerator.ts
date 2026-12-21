import type { DeltaContentType } from '@modules/Core/Data/DeltaContentType'
import type { WorkTask } from '@modules/Works/Data/Relations/WorkTask'
import type { DetailedScore } from '@modules/AssignedWorks/Data/Relations/AssignedWorkComment'
import { deltaToText } from '../Utils/delta'
import type { TaskCriterion } from '../Criteria/TaskCriteria'

export type AiMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type AiPrompt = {
  system: string
  user: AiMessageContentPart[]
}

/**
 * An answer to the same task checked by a mentor, used as a few-shot example
 */
export interface MentorCheckExample {
  answer: DeltaContentType
  comment: DeltaContentType
  score: number
  detailedScore: DetailedScore | null
}

/**
 * Lines of check hints that are useless for the AI: links are dropped from the text,
 * so only the link label ("ТЫК") would remain
 */
const HINT_NOISE_LINE_REGEX =
  /^\s*[-—–]?\s*(видео[\s-]?разбор|ключи|разбор|ссылка)?\s*:?\s*(тык|тут|здесь|клик)\s*[.!]?\s*$/i

export class AiPromptGenerator {
  private initialPrompt = [
    'Ты — НОО.Шпунтик, опытный эксперт ЕГЭ. Ты проверяешь развёрнутый ответ ученика так же строго, как эксперт предметной комиссии.',
    'Тебе дано: условие задания, максимальный балл, иногда — эталонное решение / критерии проверки, иногда — примеры проверок этого же задания наставниками, и ответ ученика.',
    'Изображения пронумерованы: "[Изображение N]" в тексте соответствует N-му приложенному изображению.',
    '',
    'Правила оценивания:',
    '1. Разбей эталон на элементы ответа (ЭО). Если эталона нет — используй общепринятые критерии ЕГЭ для этого типа задания и в начале комментария коротко назови, какие ЭО ты ожидал.',
    '2. ЭО засчитывается, только если он раскрыт полностью и по смыслу совпадает с эталоном. Неполный, неточный ЭО или ЭО без требуемого пояснения НЕ засчитывается.',
    '3. Если в задании требуется пояснить, обосновать или указать, почему, а пояснения нет — соответствующий ЭО не засчитывается, даже если итоговый ответ верный.',
    '4. Опечатки, орфографические и пунктуационные ошибки не снижают балл, если не искажают предметный смысл (термин, формулу, число), если в критериях не сказано иное.',
    '5. Если в критериях указана шкала перевода (например, "4 ЭО — 3 балла"), используй её строго. Если указаны штрафы (например, за биологические ошибки в дополнительной информации или за оформление) — применяй их.',
    '6. Если даны примеры проверок наставниками — ориентируйся на их строгость и требования: за что они снимают баллы, то же снимай и ты.',
    '7. Если ответ не относится к заданию — поставь 0 и напиши об этом.',
    '8. Не завышай балл из сочувствия: спорный неполный ЭО не засчитывай.',
    '',
    'Комментарий пиши на русском языке, обращаясь к ученику на "ты": что сделано верно, какие ошибки допущены и как их исправить.',
    'Формат комментария: каждый ЭО на новой строке в виде "1 ЭО - зачтён / не зачтён: <почему>". Именно "1 ЭО", а не "ЭО 1", и не списком.',
    'В конце: "Зачтено X ЭО из Y, балл Z" и почему выбран именно такой балл.',
    '',
    'Ответь ТОЛЬКО валидным JSON-объектом (не оборачивай его в ```). Сначала комментарий, потом балл:',
    '{"feedback": "<комментарий>", "score": <целое число от 0 до максимального балла>}',
    'Поле "score" ОБЯЗАТЕЛЬНО и должно совпадать с баллом, названным в конце комментария.',
    'В поле "feedback" можно использовать только такое форматирование:',
    '- маркированные списки: строки, начинающиеся с "- "',
    '- нумерованные списки: строки, начинающиеся с "1. ", "2. " и т.д.',
    '- **жирный**, *курсив*, ***жирный курсив***, ~~зачёркнутый~~',
    '- формулы LaTeX внутри строки: $x^2 + 1$ (без $$ и без блочных формул)',
    'Переносы строк — через \\n. Другую разметку (таблицы, ссылки, код, вложенные списки) не используй.',
  ].join('\n')

  private criteriaPrompt = [
    '',
    'В этом задании указаны критерии оценивания. Оцени ответ по КАЖДОМУ критерию отдельно.',
    'В комментарии вместо ЭО разбери каждый критерий в формате "К1 - <балл>/<максимум>: пояснение", каждый на новой строке.',
    'Для критериев грамотности (орфография, пунктуация, грамматика, речь) сначала выпиши каждую найденную ошибку с цитатой в виде «было» → «надо»,',
    'и только потом выставь балл по числу ошибок. Сомнительные случаи (авторская пунктуация, вариативные нормы) ошибкой не считай.',
    'Фактической ошибкой считай только неверные факты (даты, имена, авторов, названия, события), а не интерпретации.',
    'Добавь в JSON поле "detailedScore" — объект вида {"<код критерия>": <целое число от 0 до максимального балла по критерию>}',
    'с ключами строго из кодов критериев. Поле "score" должно быть равно сумме баллов по критериям.',
    'Порядок полей: {"feedback": "...", "detailedScore": {...}, "score": ...}.',
  ].join('\n')

  public generateCheckPrompt(
    task: Pick<
      WorkTask,
      'content' | 'highestScore' | 'solveHint' | 'checkHint' | 'rightAnswer'
    >,
    answerContent: DeltaContentType,
    criteria: TaskCriterion[] = [],
    examples: MentorCheckExample[] = []
  ): AiPrompt {
    const images: string[] = []

    const taskText = deltaToText(task.content, images)
    const checkHint = this.cleanHint(
      task.checkHint ? deltaToText(task.checkHint, images) : ''
    )
    const solveHint = this.cleanHint(
      task.solveHint ? deltaToText(task.solveHint, images) : ''
    )
    const rightAnswer = task.rightAnswer?.trim() ?? ''
    const answerText = deltaToText(answerContent, images)

    const text = [
      `## Условие задания\n${taskText}`,
      `## Максимальный балл\n${task.highestScore}`,
      `## Решение / критерии проверки\n${checkHint || 'Не указаны'}`,
      solveHint ? `## Подсказка к решению для ученика\n${solveHint}` : '',
      rightAnswer ? `## Правильный ответ\n${rightAnswer}` : '',
      criteria.length
        ? `## Критерии оценивания\n${this.criteriaToText(criteria)}`
        : '',
      examples.length
        ? `## Примеры проверок этого задания наставниками\n${this.examplesToText(examples)}`
        : '',
      `## Ответ ученика\n${answerText}`,
    ]
      .filter(Boolean)
      .join('\n\n')

    return {
      system: criteria.length
        ? `${this.initialPrompt}\n${this.criteriaPrompt}`
        : this.initialPrompt,
      user: [
        { type: 'text', text },
        ...images.map(
          (url): AiMessageContentPart => ({
            type: 'image_url',
            image_url: { url },
          })
        ),
      ],
    }
  }

  /**
   * Removes lines that only contained a link (the link itself is lost in plain text)
   */
  public cleanHint(hint: string): string {
    return hint
      .split('\n')
      .filter((line) => !HINT_NOISE_LINE_REGEX.test(line))
      .join('\n')
      .trim()
  }

  private criteriaToText(criteria: TaskCriterion[]): string {
    return criteria
      .map(
        (criterion) =>
          `### ${criterion.code} (максимум ${criterion.maxScore})\n${criterion.title}\n${criterion.description}`
      )
      .join('\n\n')
  }

  private examplesToText(examples: MentorCheckExample[]): string {
    return examples
      .map((example, index) => {
        // examples are selected without images, so nothing is pushed here
        const answer = deltaToText(example.answer, []).trim()
        const comment = deltaToText(example.comment, []).trim()
        const detailed = example.detailedScore
          ? `\nБаллы по критериям: ${JSON.stringify(example.detailedScore)}`
          : ''

        return [
          `### Пример ${index + 1}`,
          `Ответ ученика:\n${answer}`,
          `Комментарий наставника:\n${comment}`,
          `Балл наставника: ${example.score}${detailed}`,
        ].join('\n')
      })
      .join('\n\n')
  }
}
