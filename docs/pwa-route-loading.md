# PWA Route Loading Policy

## Problem

`PreloadAllModules` starts downloading every lazy route after the initial navigation becomes stable. The current production build contains 95 lazy JavaScript chunks with a combined uncompressed size of about 5.14 MiB, including 3D and device-management features that many sessions never open.

## Policy

The root router explicitly uses `NoPreloading`. A feature chunk is requested when the user first navigates to that feature. Angular Service Worker can then retain the hashed file for later visits.

This keeps the application shell responsive and avoids background traffic during an idle control session. The first visit to a feature may take one network round trip; later visits use the browser or Service Worker cache.

For the full first-install benefit, combine this policy with the separate `perf/pwa-lazy-route-cache` change, which prevents the Service Worker installer from eagerly downloading the same route chunks.

## Verification

```powershell
node scripts/pwa-route-loading-check.js
npm run test:protocol
npm run build:prod
```
