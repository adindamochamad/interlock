/**
 * The exact JSON body `voice.transcribe` POSTs to AssemblyAI's `/v2/transcript`.
 *
 * Kept as a pure function so a test can pin the wire format. The singular
 * `speech_model` field was deprecated by the provider and started returning
 * HTTP 400 — every mocked test stayed green while the live deployment refused
 * every voice reason. `speech_models` is an ordered preference list; the
 * provider uses the first model available and falls back down the list.
 */
export const SPEECH_MODELS = ["universal-3-5-pro", "universal-2"] as const;

export function transcriptRequestBody(audioUrl: string) {
  return { audio_url: audioUrl, speech_models: [...SPEECH_MODELS] };
}
