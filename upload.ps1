param([Parameter(Mandatory=$true)][string]$Dest, [string]$Target = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$scp = if (Test-Path "$env:SystemRoot\System32\OpenSSH\scp.exe") { "$env:SystemRoot\System32\OpenSSH\scp.exe" } else { 'scp' }
$ssh = if (Test-Path "$env:SystemRoot\System32\OpenSSH\ssh.exe") { "$env:SystemRoot\System32\OpenSSH\ssh.exe" } else { 'ssh' }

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

function Free-Name([string]$name, [scriptblock]$exists) {
  $base = [IO.Path]::GetFileNameWithoutExtension($name); $ext = [IO.Path]::GetExtension($name)
  $cand = $name; $i = 1
  while (& $exists $cand) { $cand = "$base ($i)$ext"; $i++ }
  $cand
}

$done = @()
foreach ($f in $dlg.FileNames) {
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
    & $scp -p -o BatchMode=yes -o ConnectTimeout=15 $f "${Target}:${remote}" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "scp failed for $name (exit $LASTEXITCODE)" }
  } else {
    $final = Free-Name $name { param($n) Test-Path -LiteralPath (Join-Path $Dest $n) }
    Copy-Item -LiteralPath $f -Destination (Join-Path $Dest $final)
  }
  $done += $final
}
Write-Output ($done -join ', ')
