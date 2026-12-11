# Runs a Python script in a separate, window-less Blender (does not touch the Blender you have open).
# Usage: powershell -ExecutionPolicy Bypass -File tools\blender_bg.ps1 -Blend models\red+line.blend -Script blender\import_redline_blend.py
param([string]$Blend = '', [Parameter(Mandatory = $true)][string]$Script, [string]$Exe = '')
if (-not $Exe) {
  $cands = @(
    'C:\Program Files (x86)\Steam\steamapps\common\Blender\blender.exe',
    'C:\Program Files\Blender Foundation\Blender\blender.exe'
  ) + (Get-ChildItem 'C:\Program Files\Blender Foundation' -Filter blender.exe -Recurse -ErrorAction SilentlyContinue | ForEach-Object FullName)
  $Exe = $cands | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
if (-not $Exe) { throw 'blender.exe not found; pass -Exe <path>' }
$bargs = @('-b')
if ($Blend) { $bargs += (Resolve-Path $Blend).Path }
$bargs += @('--python-exit-code', '1', '--python', (Resolve-Path $Script).Path)
& $Exe @bargs
exit $LASTEXITCODE
