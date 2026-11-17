# Media timing analysis

`eddy_analyze_media` analyses an owned MP4 project asset through the existing browser executor. It returns signal evidence and never writes a composition/source/build. List or import media normally, claim the authoring session for the executor operation, and pass `assetId`; user event timestamps are unnecessary. The Site tool handles its claim automatically. MCP takes `sessionId`, `claimToken` and `expectedVersion` as usual. Keep the project open.

Inputs optionally select `families: ['audio','video']`, source `startSeconds`/`endSeconds`, `sensitivity: 'strong'|'medium'|'all'`, and `maxCandidates`. Defaults analyse both families at medium strength with 64 candidates. A request covers at most 120 seconds and an existing asset of at most 100 MB; use explicit source ranges for longer material. The maximum output is 256 candidates. Strength-ranked candidates are balanced across cue types to prevent silence boundaries starving onsets/cuts, then returned chronologically. Counts explicitly report candidates below sensitivity and omitted by the requested limit. `all` retains low-strength detected candidates up to that reported limit; signal noise floors and debounce still apply.

Audio pools channel energy in 10 ms windows, detects positive RMS jumps and amplitude changes, debounces neighbouring peaks and finds near-silence runs of at least 120 ms. Channel pooling avoids opposite-phase cancellation. Beat candidates require at least four significant detected onsets, 0.25–2 second median intervals, and at least 85% agreement within 8%; it never synthesises a beat grid. Audio below RMS .0001 has no useful signal. Near-silence is RMS below max(.001, 1.5% of the range peak). Startup/range-edge jumps are retained with low confidence and explicit boundary metadata because decoder priming or clipped context can resemble a transient.

Video compares 64×36 RGB samples at 8 Hz. Strong intervals are refined using adjacent frames and original presentation timestamps, capped at the 64 strongest intervals. Other candidates retain their coarse resolution; a message reports the refinement cap. Local pixel-difference peaks are frame-change candidates; differences >=.28 are scene-cut candidates. Sustained sampled change regions use cumulative change strength. These are heuristics: camera movement, flashes or exposure changes can resemble cuts, and sub-125 ms events between samples can be missed. There is no semantic vision. Stream metadata includes source dimensions, duration, first timestamps, codec, audio sample rate/channels and an estimated packet frame rate; original presentation timestamps remain authoritative for variable-rate sources.

Each cue preserves `sourceTimeSeconds` independently. With a current built composition, `frame` is that source timestamp rounded independently at composition fps; it is not automatically an offset-adjusted composition frame. To map a Video, pass `elementId` with analysis, or use `eddy_map_media_cues` with `elementId` and selected `sourceTimes`. The Video must use the analysed asset for inline mapping. Mapping reports:

```text
local seconds = source seconds - sourceStartFrame / fps
composition seconds = local seconds + inFrame / fps
composition frame = round(source seconds * fps) - sourceStartFrame + inFrame
```

No cumulative frame increments are used. Exact seconds and quantised frame seconds are separate. `active` requires both the exact event and its rounded frame to fall within the document/element/ancestor ranges; hidden elements/ancestors are inactive. Trimmed-out cues remain evidence but are marked inactive. Offsets use composition frames, regardless of source rate. Analysis without `elementId` also works with unbuilt source; mapping needs a current build.

Agents choose relevant events and author normal editable properties/tracks/transitions. Confidence is advisory; returned cues are not choreography. Inspect useful rendered frames/ranges and revise as needed. Eddy playback/export stays muted, so audio analysis supplies timing evidence rather than an authored soundtrack.

The workspace owns a four-entry / 512 KB LRU of summaries keyed by source URL, R2 content identity, analyser version and parameters. Changed bytes invalidate identity and old source summaries; the output also records SHA-256. Cache hits retain neither blobs nor decoded surfaces. A closed workspace clears summaries, and each operation disposes its separate Input, sinks/decoders and audio samples. Existing executor receipts reconcile repeated requests without extraction; their ordinary 24-hour delivery/cleanup lifecycle applies. No preview seek cache, retained playback decoder, renderer or document effects contract is changed.

No audio, no useful cues and unsupported decodable families return explicit messages. Invalid/corrupt or unrecognised MP4 streams reject clearly, without fabricated events. Cancellation disposes the offline input. Browser codec support and decoder details bound reproducibility; heuristics are not frame-perfect semantic truth.

Run checks after `npm run sites:build`:

```text
node --import tsx scripts/media-cue-check.ts --output=C:/dev/Eddy/output/brief-19-media-cue-sync
node --import tsx scripts/media-cue-tool-check.ts --output=C:/dev/Eddy/output/brief-19-media-cue-sync
node --import tsx scripts/capability-selection-agent.ts --suite=media-cues --output=C:/dev/Eddy/output/brief-19-media-cue-sync
```

The last command runs four independent real ephemeral agents over disposable local D1/R2 and the actual MCP/browser compiler/PNG inspection path. Their requests give no event timestamps or prescribed aesthetic response. Scoring checks ordinary editable tracks/lifecycles, significant-event alignment, canonical offset mapping, selective mixed-event use and multiple model-visible frames. Source snapshots, tool evidence, build provenance and selection results remain outside the checkout. Synthetic MP4 fixtures are retained by path; intermediate raw samples are discarded. `EDDY_TEST_BROWSER` can select an installed Chrome executable for the new checks.
