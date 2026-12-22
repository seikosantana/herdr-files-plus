param([Parameter(Mandatory=$true)][string]$Dest, [string]$Target = '', [string]$Files = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$scp = if (Test-Path "$env:SystemRoot\System32\OpenSSH\scp.exe") { "$env:SystemRoot\System32\OpenSSH\scp.exe" } else { 'scp' }
$ssh = if (Test-Path "$env:SystemRoot\System32\OpenSSH\ssh.exe") { "$env:SystemRoot\System32\OpenSSH\ssh.exe" } else { 'ssh' }

if ($Files) {
  # Dropped paths, joined with '|' (never valid in a Windows name).
  $names = $Files.Split('|') | Where-Object { $_ }
} else {
  $dlg = New-Object System.Windows.Forms.OpenFileDialog
  $dlg.Multiselect = $true
  $dlg.Title = 'Upload to ' + $Dest
  $dlg.InitialDirectory = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path
  # A hidden topmost owner keeps the dialog in front of the app window.
  $owner = New-Object System.Windows.Forms.Form
  $owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.Opacity = 0
  $owner.Show()
  $res = $dlg.ShowDialog($owner)
  $owner.Close()
  if ($res -ne [System.Windows.Forms.DialogResult]::OK) { Write-Output 'cancelled'; exit 0 }
  $names = $dlg.FileNames
}

function Free-Name([string]$name, [scriptblock]$exists) {
  $base = [IO.Path]::GetFileNameWithoutExtension($name); $ext = [IO.Path]::GetExtension($name)
  $cand = $name; $i = 1
  while (& $exists $cand) { $cand = "$base ($i)$ext"; $i++ }
  $cand
}

$done = @()
foreach ($f in $names) {
  $isDir = Test-Path -LiteralPath $f -PathType Container
  $name = Split-Path -Leaf $f
  if ($Target) {
    $exists = {
      param($n)
      $q = "$Dest/$n".Replace("'", "'\''")
      & $ssh -o BatchMode=yes -o ConnectTimeout=15 $Target "test -e '$q'" 2>&1 | Out-Null
      $LASTEXITCODE -eq 0
    }
    $final = Free-Name $name $exists
    $remote = "$Dest/$final"
    $rec = if ($isDir) { '-r' } else { '-q' }
    & $scp $rec -p -o BatchMode=yes -o ConnectTimeout=15 $f "${Target}:${remote}" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "scp failed for $name (exit $LASTEXITCODE)" }
  } else {
    $final = Free-Name $name { param($n) Test-Path -LiteralPath (Join-Path $Dest $n) }
    Copy-Item -LiteralPath $f -Destination (Join-Path $Dest $final) -Recurse
  }
  $done += $final
}
Write-Output ($done -join ', ')
