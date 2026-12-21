/**
 * "Code phrase" tasks: the student types a phrase said on a webinar to prove attendance.
 * They are checked without AI: typos and punctuation must not matter.
 */

const CODE_PHRASE_TASK_REGEX = /кодов\p{L}*\s+фраз/iu

/** Prefixes of the reference phrase in the check hint, e.g. "Эталон кодовой фразы:" */
const REFERENCE_PREFIX_REGEX =
  /^[^\n:]*(эталон|кодов\p{L}*\s+фраз|ответ)[^\n:]*:\s*/iu

/** Minimal similarity (0..1) to accept the phrase */
export const CODE_PHRASE_MIN_SIMILARITY = 0.8

export function isCodePhraseTask(taskText: string): boolean {
  return CODE_PHRASE_TASK_REGEX.test(taskText)
}

export function extractReferencePhrase(checkHint: string): string {
  return checkHint.trim().replace(REFERENCE_PREFIX_REGEX, '').trim()
}

export function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)

  for (let i = 1; i <= a.length; i++) {
    const current = [i]

    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }

    previous = current
  }

  return previous[b.length]
}

/**
 * Similarity of two phrases from 0 to 1, based on the Levenshtein distance of normalized texts
 */
export function phraseSimilarity(a: string, b: string): number {
  const x = normalizePhrase(a)
  const y = normalizePhrase(b)

  if (!x.length && !y.length) {
    return 1
  }

  return 1 - levenshtein(x, y) / Math.max(x.length, y.length)
}
