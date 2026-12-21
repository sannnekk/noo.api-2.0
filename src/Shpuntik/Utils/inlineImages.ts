import type { AiMessageContentPart } from '../Services/AiPromptGenerator'

/** Images bigger than this are sent as links */
const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024

const DOWNLOAD_TIMEOUT_MS = 20_000

async function toDataUrl(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })

    if (!response.ok) {
      return null
    }

    const contentType = response.headers.get('content-type')?.split(';')[0]

    if (!contentType?.startsWith('image/')) {
      return null
    }

    const buffer = Buffer.from(await response.arrayBuffer())

    if (buffer.byteLength > MAX_INLINE_IMAGE_BYTES) {
      return null
    }

    return `data:${contentType};base64,${buffer.toString('base64')}`
  } catch {
    return null
  }
}

/**
 * The AI provider downloads images from our CDN very slowly and often gives up after a minute.
 * So images are downloaded here and sent inline as data urls. If an image can not be downloaded,
 * its url is kept as is.
 */
export async function inlineImages(
  parts: AiMessageContentPart[]
): Promise<AiMessageContentPart[]> {
  return Promise.all(
    parts.map(async (part) => {
      if (part.type !== 'image_url' || !/^https?:/.test(part.image_url.url)) {
        return part
      }

      const dataUrl = await toDataUrl(part.image_url.url)

      return dataUrl ? { type: 'image_url', image_url: { url: dataUrl } } : part
    })
  )
}
