$ErrorActionPreference = "Stop"

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $repoRoot

& node ".\node_modules\tsx\dist\cli.mjs" ".\src\mcp\server.ts"
