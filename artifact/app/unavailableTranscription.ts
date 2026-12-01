/** The Whisper model host is outside the artifact network policy. */
export class TranscriptionCache {
  async transcribe(): Promise<never> { throw new Error("Speech transcription is not available in the Claude-hosted Eddy. Use the local version."); }
  dispose() {}
}
