param([Parameter(Mandatory=$true)][string]$Src, [string]$Target = '', [string]$Dest = '', [string]$Progress = '')
$ErrorActionPreference = 'Stop'
$scp = if (Test-Path "$env:SystemRoot\System32\OpenSSH\scp.exe") { "$env:SystemRoot\System32\OpenSSH\scp.exe" } else { 'scp' }
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$tmp = $null
try {
  if ($Target) {
    # Remote: scp into a private temp folder first, then claim a free name in Downloads.
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('herdr-dl-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    # Total size for the progress bar (0 = unknown). No double quotes: PowerShell 5.1 mangles them.
    $total = 0
    if ($Progress) {
      New-Item -ItemType Directory -Force -Path (Split-Path $Progress) | Out-Null
      $ssh = $scp -replace 'scp(\.exe)?$', 'ssh$1'
      $remote = if ($Src -like '~/*') { "~/'" + $Src.Substring(2).Replace("'", "'\''") + "'" } else { "'" + $Src.Replace("'", "'\''") + "'" }
      $count = "find -L $remote -type f -printf '%s\n' | awk '{s+=`$1} END {print s+0}'"
      try { $total = [long](& $ssh -o BatchMode=yes -o ConnectTimeout=15 $Target $count 2>$null) } catch {}
    }
    # scp locks the file it is writing and a folder listing keeps its old size; a handle
    # that only asks for attributes is allowed past the lock and sees the live size.
    if ($Progress) {
      Add-Type -Namespace HerdrDl -Name Size -MemberDefinition @"
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
[DllImport("kernel32.dll")] static extern bool GetFileSizeEx(Microsoft.Win32.SafeHandles.SafeFileHandle file, out long size);
public static long Of(string path) {
  using (var h = CreateFileW(@"\\?\" + path, 0x80, 7, IntPtr.Zero, 3, 0, IntPtr.Zero)) { long n; return !h.IsInvalid && GetFileSizeEx(h, out n) ? n : 0; }
}
"@
    }
    # Quote for the Windows command line.
    $quote = { param($a) '"' + ($a -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' }
    $psi = New-Object Diagnostics.ProcessStartInfo $scp
    $psi.Arguments = '-r -p -o BatchMode=yes -o ConnectTimeout=15 ' + (& $quote "${Target}:${Src}") + ' ' + (& $quote $tmp)
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardError = $true
    $p = [Diagnostics.Process]::Start($psi)
    $errors = $p.StandardError.ReadToEndAsync()
    while (-not $p.WaitForExit(500)) {
      if ($Progress) {
        try {
          $done = [long]0
          foreach ($f in Get-ChildItem -LiteralPath $tmp -Recurse -Force -File -ErrorAction SilentlyContinue) { $done += [HerdrDl.Size]::Of($f.FullName) }
          [IO.File]::WriteAllText($Progress, "$done $total")
        } catch {}
      }
    }
    if ($p.ExitCode -ne 0) { throw "scp failed: $($errors.Result.Trim())" }
    $got = @(Get-ChildItem -LiteralPath $tmp -Force)
    if ($got.Count -ne 1) { throw "The path matches $($got.Count) items; give one file or folder" }
    $local = $got[0].FullName
  } else { $local = $Src -replace '^~(?=$|[\\/])', $env:USERPROFILE }
  $dl = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path
  $item = Get-Item -LiteralPath $local -Force
  $isDir = $item.PSIsContainer
  # Where to save: absolute, ~ or relative to Downloads. An existing folder keeps the source's name.
  $want = $Dest -replace '^~(?=$|[\\/])', $env:USERPROFILE
  if (-not $want) { $want = $dl } elseif (-not [IO.Path]::IsPathRooted($want)) { $want = Join-Path $dl $want }
  $want = [IO.Path]::GetFullPath($want)
  if (-not $Dest -or $Dest -match '[\\/]$' -or (Test-Path -LiteralPath $want -PathType Container)) { $want = Join-Path $want $item.Name }
  $parent = [IO.Path]::GetDirectoryName($want)
  if ($isDir -and ($parent + '\').StartsWith($item.FullName.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Cannot save a folder inside itself' }
  [IO.Directory]::CreateDirectory($parent) | Out-Null
  $base = if ($isDir) { [IO.Path]::GetFileName($want) } else { [IO.Path]::GetFileNameWithoutExtension($want) }
  $ext = if ($isDir) { '' } else { [IO.Path]::GetExtension($want) }
  $out = $want
  $i = 1
  while (Test-Path -LiteralPath $out) { $out = Join-Path $parent "$base ($i)$ext"; $i++ }
  Copy-Item -LiteralPath $local -Destination $out -Recurse -Force
  Write-Output $out
} finally { if ($Progress) { Remove-Item -LiteralPath $Progress -Force -ErrorAction SilentlyContinue }
  if($tmp -and (Test-Path -LiteralPath $tmp)) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue } }
