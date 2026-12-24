$ErrorActionPreference = 'Stop'
$env:TS_NODE_COMPILER_OPTIONS = '{ "module": "commonjs" }'
$env:NODE_PATH = (Get-Location).Path
npx ts-node -P tsconfig.json scripts/protocol-smoke-test.ts
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node scripts/pwa-server-smoke-test.js
exit $LASTEXITCODE
