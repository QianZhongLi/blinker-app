$ErrorActionPreference = 'Stop'
$env:TS_NODE_COMPILER_OPTIONS = '{ "module": "commonjs" }'
$env:NODE_PATH = (Get-Location).Path
npx ts-node -P tsconfig.json scripts/layouter-wire-benchmark.ts @args
exit $LASTEXITCODE
