# PWA Cache Policy

## Goal

Keep the control page fast on repeat visits without downloading every feature page during the first PWA installation.

## Asset groups

- `blinker-shell` prefetches the files required to start the application: runtime, polyfills, main bundle, global scripts, styles, manifest and index.
- `blinker-route-chunks` downloads route and feature chunks only when the user opens that feature, then keeps them in the Service Worker cache.
- `assets` continues to cache images, icons and fonts on demand.

The order is intentional. Angular Service Worker assigns a generated file to the first matching asset group, so shell bundles are claimed before the broad `/*.js` lazy rule.

## Trade-off

A feature page that has never been opened still needs a network connection on its first visit. Once opened successfully, its hashed chunk remains available from the PWA cache. This is appropriate for the web control application because device operation already depends on the MQTT or HTTP service.

## Verification

Run:

```powershell
npm run test:pwa-cache
npm run build:prod
```

After the production build, inspect `www/ngsw.json`: initial bundles should belong to `blinker-shell`, while 3D, device configuration and other route chunks should belong to `blinker-route-chunks` without being listed for eager installation.
