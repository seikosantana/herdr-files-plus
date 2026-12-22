param([Parameter(Mandatory=$true)][string]$Src, [Parameter(Mandatory=$true)][string]$Dest, [string]$Target = '')
$ErrorActionPreference = 'Stop'
$scp = if (Test-Path "$env:SystemRoot\System32\OpenSSH\scp.exe") { "$env:SystemRoot\System32\OpenSSH\scp.exe" } else { 'scp' }
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Dest) | Out-Null
if ($Target) {
  & $scp -p -o BatchMode=yes -o ConnectTimeout=15 "${Target}:${Src}" $Dest 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "scp failed (exit $LASTEXITCODE)" }
} else { Copy-Item -LiteralPath $Src -Destination $Dest -Force }
Write-Output $Dest
