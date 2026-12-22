param([Parameter(Mandatory=$true)][string]$Dest, [Parameter(Mandatory=$true)][string]$Files)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$destFull = [IO.Path]::GetFullPath($Dest).TrimEnd('\')
$moved = @(); $skipped = @()
foreach ($f in ($Files.Split('|') | Where-Object { $_ })) {
  $src = [IO.Path]::GetFullPath($f).TrimEnd('\')
  $name = Split-Path -Leaf $src
  $to = Join-Path $destFull $name
  # Never into itself or a descendant, never a no-op, never over something that exists.
  if ($destFull -eq $src -or $destFull.StartsWith($src + '\', [StringComparison]::OrdinalIgnoreCase) -or
      (Split-Path -Parent $src) -eq $destFull -or (Test-Path -LiteralPath $to)) { $skipped += $name; continue }
  Move-Item -LiteralPath $src -Destination $to
  $moved += $name
}
Write-Output ("moved:" + ($moved -join ', ') + "|skipped:" + ($skipped -join ', '))
