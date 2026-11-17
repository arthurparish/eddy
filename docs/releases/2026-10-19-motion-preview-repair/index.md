# Motion preview starvation repair — 2026-10-19

The live preview could remain on frame zero while the playback clock advanced. A full-scene asynchronous raster capture was cancelled on each incoming frame; a moderately detailed 1080p composition could never finish a frame during playback. Paused frame checks concealed the failure.

Live Player rendering now uses native browser paint for ordinary 2D springs and typography. PNG/encoder rendering and authored Corner Pin surfaces retain their existing raster paths. The project document, saved source, history, storage bindings and access policy are unchanged.

The original 183-element, 900-frame workload failed without the editor mounted: all 36 measured playback samples were stale, with the last clock at 120 and painted canvas at 0. The one-text control passed. After the repair, the original full composition presented all 900 sampled frames with zero stale frames and zero marker lag in 30,235 ms on this host. This is a focused regression result, not general performance certification.

Validation: `npm run typecheck`, `node --import tsx scripts/motion-typography-check.ts`, `npm run editor:check`, and `npm run sites:build` pass. The browser regression is `node --import tsx scripts/motion-playback-check.ts --document=<snapshot.json>` followed by its Run playback check action, with Entire composition selected. A real PNG at frame 899 rendered at 1920×1080 and was inspected beside the native preview. The full H.264/parity matrix was not rerun; encoder rendering was not modified.

Local evidence is retained at [the repair evidence directory](C:/dev/Eddy/output/motion-preview-repair). Its release manifest records the exact pushed commit, dependency/build identities, saved Site version, archive digest and deployment outcome. The commit containing this index is the application source identity; post-publication receipts are separate evidence.
