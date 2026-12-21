import OpenAI from 'openai'
import type { AiPrompt } from './AiPromptGenerator'
import { inlineImages } from '../Utils/inlineImages'

/**
 * Request timeout per attempt, seconds. Essays and tasks with several images
 * regularly take 1-3 minutes with reasoning enabled.
 */
const DEFAULT_TIMEOUT = 180

export type AiRequestErrorKind = 'timeout' | 'image' | 'other'

export class AiRequestError extends Error {
  public constructor(
    public readonly kind: AiRequestErrorKind,
    message: string
  ) {
    super(message)
  }
}

export class AiInteractor {
  private openAiInstance: OpenAI

  private apiKey: string

  private apiUrl: string

  private model: string

  constructor() {
    this.apiKey = String(process.env.DEEPSEEK_API_KEY)
    this.apiUrl = process.env.OPENAI_API_URL || 'https://api.deepseek.com'
    this.model = process.env.OPENAI_MODEL || 'deepseek-v4-flash'
    this.openAiInstance = new OpenAI({
      apiKey: this.apiKey,
      baseURL: this.apiUrl,
      timeout: 15 * 60000,
      // a timed out request is very likely to time out again: retry only once
      maxRetries: 1,
    })
  }

  public async sendRequest(
    prompt: AiPrompt,
    timeout: number = DEFAULT_TIMEOUT
  ): Promise<string> {
    const userContent = await inlineImages(prompt.user)

    try {
      const completion = await this.openAiInstance.chat.completions.create(
        {
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: userContent },
          ],
          model: this.model,
          response_format: { type: 'json_object' },
          stream: false,
          // deepseek-specific: reasoning is enabled, but kept short
          ...({ thinking: { type: 'enabled' } } as object),
          ...{ reasoning_effort: 'low' },
        },
        { timeout: timeout * 1000 }
      )

      return completion.choices[0]?.message?.content ?? ''
    } catch (error: any) {
      throw this.toAiRequestError(error)
    }
  }

  private toAiRequestError(error: any): AiRequestError {
    const message = String(error?.message ?? error)

    if (
      error instanceof OpenAI.APIConnectionTimeoutError ||
      /timed? ?out/i.test(message)
    ) {
      return new AiRequestError('timeout', message)
    }

    if (/download image|image/i.test(message) && error?.status === 400) {
      return new AiRequestError('image', message)
    }

    return new AiRequestError('other', message)
  }
}
