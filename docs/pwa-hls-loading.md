# Lazy HLS Player Loading

## Scope

Only the Layouter2 video widget uses `hls.js`. Importing it at module scope placed about 1.22 MiB of uncompressed library code in the production `main` bundle even for users without a video widget.

The video widget now imports `hls.js` when an HLS stream is initialized. Normal device pages and non-HLS widgets do not request that chunk.

## Lifecycle safety

- Refreshing a stream destroys the previous HLS instance before loading another one.
- Each asynchronous import receives a generation number.
- Leaving the page or starting a newer refresh invalidates an older pending import.
- A stale `MANIFEST_PARSED` callback cannot change the current component state.

The stream URL, autoplay mode and existing widget UI are unchanged.

## Verification

```powershell
node scripts/pwa-hls-loading-check.js
npm run test:protocol
npm run build:prod
```

The production bundle report should no longer list `hls.js/dist/hls.mjs` in `main`; it should appear in a lazy chunk requested by the video widget.
