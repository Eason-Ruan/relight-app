param([string]$BindHost='127.0.0.1', [int]$ApiPort=3000)
$ErrorActionPreference='Stop'
$frontRoot=Split-Path -Parent $PSScriptRoot
$courseRoot=Split-Path -Parent $frontRoot
$devRoot=Join-Path $courseRoot 'Development'
$bundle=(Get-Content -LiteralPath (Join-Path $frontRoot 'app.json') -Raw | ConvertFrom-Json).expo.ios.bundleIdentifier
. (Join-Path $devRoot 'tools\Enter-RelightApp.ps1')
$env:APPLE_AUDIENCE=$bundle
$env:HOST=$BindHost
$env:PORT=[string]$ApiPort
$env:RELIGHT_SERVER_DATA=Join-Path $devRoot 'data\apple-login-dev'
pnpm.cmd server:build
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
pnpm.cmd server:start
exit $LASTEXITCODE
