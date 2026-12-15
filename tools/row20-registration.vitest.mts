import {defineConfig} from 'vitest/config';
export default defineConfig({test:{globals:true,environment:'jsdom',maxWorkers:1,cache:false,server:{deps:{inline:[/@ionic\/angular/,/@ionic\/core/]}},setupFiles:['tools/uno-completion.setup.ts','src/test-setup.ts'],include:[
'src/app/core/device-v2/ble-direct/access-registration-*.spec.ts',
'src/app/core/device-v2/ble-direct/root-reference.spec.ts',
'src/app/core/device-v2/ble-direct/registration-presence-*.spec.ts',
'src/app/core/device-v2/ble-direct/credential-root-lifecycle.spec.ts',
'src/app/core/services/device-v2-ble-access-registration.spec.ts',
'src/app/sections/guide/ble-device/ble-device.page.spec.ts']},resolve:{alias:{'src/':new URL('../src/',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')}}});
