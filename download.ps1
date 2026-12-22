param([Parameter(Mandatory=$true)][string]$Src, [string]$Target = '')
$ErrorActionPreference = 'Stop'
$scp = if (Test-Path "$env:SystemRoot\System32\OpenSSH\scp.exe") { "$env:SystemRoot\System32\OpenSSH\scp.exe" } else { 'scp' }
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$tmp = $null
try {
  if ($Target) {
    # Remote: scp into a private temp folder first, then claim a free name in Downloads.
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('herdr-dl-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    & $scp -r -p -o BatchMode=yes -o ConnectTimeout=15 "${Target}:${Src}" $tmp 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "scp failed (exit $LASTEXITCODE)" }
    $local = (Get-ChildItem -LiteralPath $tmp -Force | Select-Object -First 1).FullName
  } else { $local = $Src }
  $dl = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path
  $item = Get-Item -LiteralPath $local -Force
  $isDir = $item.PSIsContainer
  $base = if ($isDir) { $item.Name } else { [IO.Path]::GetFileNameWithoutExtension($item.Name) }
  $ext = if ($isDir) { '' } else { $item.Extension }
  $dest = Join-Path $dl ($base + $ext)
  $i = 1
  while (Test-Path -LiteralPath $dest) { $dest = Join-Path $dl "$base ($i)$ext"; $i++ }
  Copy-Item -LiteralPath $local -Destination $dest -Recurse -Force
  Write-Output $dest
} finally { if ($tmp -and (Test-Path -LiteralPath $tmp)) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue } }
