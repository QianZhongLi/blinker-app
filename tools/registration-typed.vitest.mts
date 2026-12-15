import {defineConfig} from 'vitest/config';
export default defineConfig({test:{globals:true,environment:'jsdom',maxWorkers:1,cache:false,
 setupFiles:['tools/uno-completion.setup.ts','src/test-setup.ts'],include:[
 'src/app/core/device-v2/ble-direct/admin-task-private-holder.spec.ts',
 'src/app/core/device-v2/ble-direct/root-reference.spec.ts',
 'src/app/core/device-v2/ble-direct/access-registration-auth.spec.ts']},
 resolve:{alias:{'src/':new URL('../src/',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')}}});
