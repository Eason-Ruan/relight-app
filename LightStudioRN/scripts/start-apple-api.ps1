param([string]$BindHost='127.0.0.1', [int]$ApiPort=3000)
$ErrorActionPreference='Stop'
$frontRoot=Split-Path -Parent $PSScriptRoot
$repoRoot=Split-Path -Parent $frontRoot
$bundle=(Get-Content -LiteralPath (Join-Path $frontRoot 'app.json') -Raw | ConvertFrom-Json).expo.ios.bundleIdentifier
$env:APPLE_AUDIENCE=$bundle
$env:HOST=$BindHost
$env:PORT=[string]$ApiPort
$env:RELIGHT_SERVER_DATA=Join-Path $repoRoot 'artifacts/apple-login-dev'
Push-Location $repoRoot
try {
  pnpm.cmd server:build
  if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
  pnpm.cmd server:start
  exit $LASTEXITCODE
} finally { Pop-Location }
