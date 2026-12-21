/**
 * Mentors (by email) that are allowed to use Shpuntik when checking works.
 * Keep in sync with the frontend list (web: src/modules/assigned-works/utils/shpuntik.ts).
 */
export const SHPUNTIK_ALLOWED_MENTOR_EMAILS: readonly string[] = [
  'stolpovskihtimur@gmail.com',
  'nikolaikuzmarov29@icloud.com',
  'atrisckina@gmail.com',
  'liraeva60@gmail.com',
  'turvm30@gmail.com',
  'kvinihidzetako@yandex.ru',
  'kirasimakova231@gmail.com',
  'obraztsova.sofja@yandex.ru',
  'mskidan910@gmail.com',
  'vasilieva31viktoria@yandex.ru',
  'mchichvarkina@bk.ru',
  'kanatovaarina000@mail.ru',
  'marygrishkovets@icloud.com',
]

export function isShpuntikAllowedMentorEmail(
  email: string | null | undefined
): boolean {
  if (!email) {
    return false
  }

  return SHPUNTIK_ALLOWED_MENTOR_EMAILS.includes(email.trim().toLowerCase())
}
