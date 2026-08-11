# Lazy Timer Feature

## Finding

The timer feature was imported by both `AppModule` and `BlinkerDeviceModule`, so its routes, components and the complete `NgZorroAntdMobileModule` entered the production `main` bundle before the user opened a timer page.

Production Webpack statistics attributed about 767,580 uncompressed bytes to the old ng-zorro FESM bundle. Importing only `TabBarModule` from the package root did not reduce size because the 2021 library exposes one combined FESM file, while its apparent `tab-bar` folder is not a resolvable JavaScript secondary entry point.

## Change

- The root router lazy-loads `BlinkerTimerModule` at `/timer`.
- The feature's child route changes from `timer/:deviceId` to `:deviceId`, preserving the public URL `/timer/:deviceId`.
- Eager imports are removed from `AppModule` and `BlinkerDeviceModule`.
- Timer components, services, modals, TabBar UI and device commands remain unchanged.

## Verification

```powershell
node scripts/pwa-timer-lazy-loading-check.js
npm run test:protocol
node --openssl-legacy-provider node_modules/@angular/cli/bin/ng build --configuration=production --stats-json
```

The production build must compile every timer template, preserve the timer URL and place ng-zorro plus timer code in a lazy chunk instead of `main`.

Measured result on 2026-08-11:

- `main`: 15.98 MiB -> 14.61 MiB.
- initial total: 17.12 MiB -> 15.75 MiB.
- timer/ng-zorro lazy chunk: 1.38 MiB.
- a real browser deep link redirected from `/timer/TZ26BJ3SJ1H2` to `/timer/TZ26BJ3SJ1H2/timing` and rendered the timing/countdown tabs.
