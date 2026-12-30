/** Handed to ./worker.ts as JSON in the environment variable ALRAUNE_DICTATION. */
export interface WorkerConfig {
  /** Swift helper for the recording */
  helper: string
  helperArgs?: string[]
  /** Folder with encoder, decoder, joiner, tokens and vocabulary */
  modelDir: string
  terms: string[]
  /** Audio comes on stdin (desk buddy) instead of from the Mac's microphone; no helper is started. */
  stdinAudio?: boolean
}
