# Audible compositions

Scope confirmed with the owner on 26 October 2026. Audio is the next capability milestone; geometry animation is deferred.

- Preserve original uploaded video bytes. Human uploads choose Video only (default), Video with audio, or Audio only once; remember the asset's insertion default. Agents can choose per insertion.
- Enabled video sound stays attached until Detach Audio. Timeline objects support placement, crop, split and duplicate; detailed waveform, source trim, gain and fades belong in audio Magnify.
- Detach retains the entire source soundtrack as a reusable Media asset, inserts an aligned independent clip with the current trim/settings, and disables attached sound in the same undoable edit.
- Waveforms, mute, gain, fades, synchronized playback/mixing and audible browser MP4 export are in scope. Listen to this clip is local preview audition state and never changes export.
- Hidden objects/groups and parent timing gates suppress sound. Visual opacity/reveal do not change volume.
- Replacement preserves clip placement/settings. Optional Shift following clips resizes the replaced slot and shifts later siblings in the same group by the duration difference. Highlight affected clips before applying; preserve relative spacing and undo the whole change together.
- Existing documents remain silent unless explicitly enabled. New videos default to silent video. Imported audio and generated speech can be inserted as sound.
- Speed changes preserve pitch in preview and export, including detached preview. Default viewing speed is 1×. Source offsets, seek/restart, boundaries and synchronization are acceptance requirements.
- Undo, autosave, revisions, agent authoring and portable snapshots carry the same editable data. Original media and meaningful history remain retained.
- EQ, volume automation, geometry expansion and separate full-mix audio export are outside this milestone. Existing source formats remain WAV, MP3, audio-only AAC M4A and MP4 video; preserve the primary audio program's channels.

Implemented locally. Public Site publication and live verification are pending explicit deployment authorization.

The document stores an explicit `audioEnabled` flag, independent Audio elements and optional attached `videoAppearance.audio` mix settings. Omission keeps historical projects silent. Cropping/splitting retains the original fade envelope through optional `fadeRange` anchors; moving shifts those anchors. Editing a fade in Magnify applies a fresh envelope to the selected clip. Waveforms share requests, run at most two decoders and retain at most eight 4096-bin source summaries; decoded samples are released.

All six Remotion packages are pinned to 4.0.538 for native pitch preservation. Preview uses Player `preservePitch`; export uses the shared Sequence playback-rate clock and media `preservePitch`, then muxes AAC into H.264 MP4. Existing source guards retain bounded video seek caches/decoder reuse and frame-local compositor surfaces. Video pixels remain muted in the visual renderer; a separate sound layer prevents duplicate audio during surface capture and detached preview.

`eddy_extract_audio` is exposed through MCP and Site tools using the existing authenticated browser executor. It accepts an owned MP4, pins its identity, stores a full-source audio-only M4A through normal Media upload/verification, and returns that asset without changing source or revisions. Video import preferences use existing asset metadata; the original R2 bytes and D1 migration history are retained. Failed preference saves retry against the already uploaded video. Portable import restores both media references and video preferences.

Local acceptance completed on 26 October 2026:

- `npm run build`, `audio:check`, `audio:playback-check`, `audio:editor-check`, `speech:browser-check`, `capabilities:check`, `video:seek-check`, `video:check`, `export:codec-check`, `export:menu-check`, `sites:migration-check`, `sites:store-check`, `sites:session-check`, `sites:media-panel-check` and `mcp:check` passed. Disposable local D1/R2, mocked provider/auth endpoints and synthetic media were used; production projects/media were not modified.
- Captured real Web Audio output retains the measured 440 Hz pitch at 0.5/1/1.5/2× after pause/seek/restart, with overlapping clips mixed. Decoded AAC exports verify the same pitch, source-offset leader removal, clip boundaries, durations, attached video audio, legacy silence and missing-source failure. Preview audition excludes the other clip; export still contains the full mix. Full-source extraction is verified separately.
- Actual editor checks cover all three import modes, a failed preference retry without duplicate upload, waveform/Magnify, keyboard timeline crop/move, split, full-source aligned detach, independent gain/source trim, atomic Undo/Redo, highlighted group replacement, ordinary fixed-slot replacement, autosave/reopen and actual portable export/import. The existing speech workflow covers History restore, provider failure and durable generated audio/provenance.
- The unchanged canonical compositor, linear-mask, radial-mask and Effects suites pass. All blend/perspective lossless gates pass. Raw H.264 checks retain codec-only failures in three transparent-backdrop blend cases and nine perspective cases; plain-Image replay of the identical first failing input reproduces every residual exactly. Those raw failures and thresholds remain unchanged; these are not reported as full codec-suite passes.

Evidence is under `.cache/audio-editor`, `.cache/audio-playback` and `.cache/audio-renderer`; Script evidence uses `.scratch/evidence`. Wide and laptop Audio Magnify screenshots were visually inspected. Supported-browser/device listening and live-Site verification remain release checks after publication.
