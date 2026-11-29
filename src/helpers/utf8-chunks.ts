import type { Buffer } from 'node:buffer'
import { StringDecoder } from 'node:string_decoder'

/** Decodes one stream's chunks as UTF-8, carrying a character split across two chunks. */
export class Utf8Chunks {
  private decoder = new StringDecoder('utf8')

  write(chunk: string | Buffer): string {
    return typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
  }

  /** The stream ended: whatever incomplete bytes remain, rendered as U+FFFD. */
  end(): string {
    return this.decoder.end()
  }

  reset(): void {
    this.decoder = new StringDecoder('utf8')
  }
}
