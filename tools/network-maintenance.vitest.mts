import {defineConfig} from 'vitest/config';
export default defineConfig({test:{globals:true,environment:'jsdom',maxWorkers:1,cache:false,
  server:{deps:{inline:[/@ionic\/angular/,/@ionic\/core/]}},setupFiles:['tools/uno-completion.setup.ts','src/test-setup.ts'],
  include:['src/app/core/device-v2/ble-direct/network-maintenance.spec.ts',
    'src/app/core/services/network-maintenance.spec.ts',
    'src/app/core/device-v2/ble-direct/client.spec.ts','src/app/core/device-v2/ble-direct/secure-channel.spec.ts',
    'src/app/core/device-v2/ble-direct/session.spec.ts','src/app/core/protocol/device-v2/direct-hello.spec.ts']},
  resolve:{alias:{'src/':new URL('../src/',import.meta.url).pathname.replace(/^\/(\w:)/,'$1'),
    'capacitor-wifiprov':new URL('../node_modules/capacitor-wifiprov/src/index.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')}}});
