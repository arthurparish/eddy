# Audio, Script and speech generation

Audio is ordinary editable document data, stored with the existing element ID,
parent, visibility, lock and `[inFrame,outFrame)` lifecycle. `audioAppearance`
contains the durable Project Media `src`, `sourceStartFrame`, `muted`, linear
`gain` (0–4), `fadeInFrames` and `fadeOutFrames`. Timing uses whole composition
frames, bounded to 0–1,000,000; fade lengths must fit the active interval. Source
time is `(frame-inFrame+sourceStartFrame)/fps`, matching Video. Audio does not
paint or affect camera bounds. Audible composition playback/export extends this
foundation; see [audible compositions](audio-playback.md).

Media admits PCM WAV (8/16/24/32 bit), IEEE float WAV (32/64 bit), Layer III MP3
and one-track, audio-only AAC M4A (`audio/wav`, `audio/mpeg`, `audio/mp4`). WAV
sample rates are 8–192 kHz, with at most eight channels. Basic ISO BMFF M4A
boxes and `mp4a` sample descriptions are required; fragmented/extended boxes,
raw AAC and other codecs are deferred. Imported audio is capped at 32 MB and
one hour. The Worker parses containers and computes SHA-256 rather than trusting
an upload's duration. Browser audio controls provide an independent Media preview.
Video sound is opt-in and new human video imports default to Video only.
Older documents remain silent unless explicitly enabled.

`document.script` is optional: `{segments:[{id,text,label?,notes?,audioSrc?,
range?:{inFrame,outFrame}}]}`. No segment requires sound, timing or visuals.
IDs remain stable on edits and first-segment identity is retained by split/merge.
Split and merge clear changed audio links; text edits retain the old usable link
until regeneration succeeds. Duplication creates a new segment ID and retains
its ordinary Media reference. Limits are 200 segments, 10,000 characters per
segment, 100,000 total text characters, 200-character labels and 2,000-character
notes. Script is authoring data and is not rendered.

The Script sidebar provides add, edit, cursor split, merge next, reorder,
duplicate, remove, optional notes/range, provider/voice selection and individual
generation. Linked audio shows duration and provider/voice identity, independent
audio controls and an explicit Insert Audio element action. None of these actions
moves visual elements or changes surrounding timeline content. Normal document
Undo/Redo, autosave, History and JSON packaging carry both Script and Audio.

## Provider boundary

`sites-worker/speech.ts` defines the narrow `SpeechProvider` interface:
`id`, `model`, `listVoices()` and `synthesize({text,voiceId})`. Results contain
audio bytes, MIME, duration, voice and optional generic alignment. The first
adapter is ElevenLabs, using the official voice listing and non-streaming
`/v1/text-to-speech/{voice_id}/with-timestamps` endpoint with
`mp3_44100_128` and default `eleven_multilingual_v2`.

Configure **Worker environment secrets** with `ELEVENLABS_API_KEY`. Never put
the key in a Vite variable, source, project JSON or agent context. Optional Worker
configuration is `ELEVENLABS_MODEL_ID` and `ELEVENLABS_VOICES`, a JSON array of
`{id,name}` records. Otherwise available voices are listed from the provider.
No enterprise-only feature, SDK dependency or account tier is required. Changing
provider availability never invalidates saved Media.

Speech input is 1–5,000 characters. Generated audio is capped at 8 MB to bound
Worker base64/JSON allocation. Alignment is capped at 512 KB of UTF-8 JSON per
alignment, 20,000 items, and 200 characters per item. Original and normalized
character alignment are retained separately as generic `{unit,items:[{text,
startSeconds,endSeconds}]}` records. Missing alignment remains absent; no word
timing is invented. Timing is finite, ordered and checked against actual duration.
The adapter rejects redirects, malformed responses, provider failures and quota
errors, and has a 60-second deadline for each provider request. Errors use fixed
messages rather than reflecting response bodies or authentication data.

Generation first obtains/validates bytes, rechecks caller authority, persists
verified immutable audio to ordinary R2/D1 Media, and returns the durable asset.
The caller then chooses whether to link it. `linkScriptAudio` rejects a changed
segment text; the UI also rejects changed workspace authority. Failed provider,
R2 or D1 operations never remove old links/assets. An uncertain new R2 transfer
uses the ordinary transfer lifecycle. Provenance records provider/model/voice,
text SHA-256, generation date and optional alignment; imported portability can
attach provenance once, without changing the server-computed audio hash/duration.
Existing generation provenance is immutable.

## SDK and tools

The injected `./sdk/document` exports `AudioElement`, `AudioAppearance`,
`makeAudioAppearance`, `validateAudio`, `ScriptSegment`, `CompositionScript`,
`addScriptSegment`, `updateScriptSegment`, `splitScriptSegment`,
`mergeScriptSegments`, `reorderScriptSegment`, `removeScriptSegment`,
`duplicateScriptSegment` and `linkScriptAudio`. Source write/build/complete uses
the same document as the human UI.

`eddy_list_speech_providers` returns configured providers/models/voices.
`eddy_generate_speech` accepts the ordinary session writer parameters,
`provider`, `voiceId` and supplied `text`. It returns an ordinary asset with
`url` and `metadata.durationSeconds`, `sha256` and `generation`. It does not
mutate source or advance its CAS version. An agent can generate any supplied
text or a chosen segment's text, then independently author Audio or link that
segment through normal source. `eddy_list_assets` exposes the same metadata.
The existing `eddy_map_media_cues` operation also maps caller-selected alignment source timestamps through built Audio trim, frame offsets and parent gates; it never changes the document. Capabilities describe availability and limits without imposing a creative process.

## Verification

After building, run `npm run speech:check` and `npm run speech:browser-check`.
The former covers deterministic format parsing, provider authentication/voices,
timestamps, absent alignment, malformed inputs, failures, redirects, quota,
timeouts, storage faults and restart. The browser check uses real disposable
D1/R2 and the actual adapter behind a deterministic outbound endpoint, including
single-segment regeneration, text races, Audio controls, script operations,
History, audio preview and portable JSON. `scripts/capability-selection-agent.ts
--suite=audio-speech --output=<directory>` runs independent real Codex agents for
supplied speech, one-segment revision and the silent visual control through the
actual Site MCP and browser compiler/PNG inspection. Fixtures and evaluators
are not shipped to composing agents.

Deliberate deferrals: synchronized timeline audio playback, soundtrack mixing,
MP4 muxing, automatic captions/visual synchronization, ripple editing,
transcription changes, semantic video understanding and blend modes.

Provider references: [ElevenLabs speech with timestamps](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps/),
[voice listing](https://elevenlabs.io/docs/api-reference/voices/get-all).

## One place for audio

The project menu's **Audio & speech…** holds every audio tool. Sound, at the top, lists each audio and video clip with Gain and Mute. It also has Enable sound (for a video whose audio isn't on, or an older composition), Detach audio (for a video with sound) and Magnify…, which selects the clip and opens its Magnify tool for fades, trimming and listening. Script and speech generation follow below. Acting on a clip selects it, so the timeline and inspector show the same clip. The timeline's per-clip Detach Audio and Magnify remain as shortcuts.
