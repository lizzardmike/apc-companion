# Builds companion\dist\APC Companion\ (and APC-Companion-<version>.zip next to it):
#   APC Companion.exe      tray program (C#, .NET Framework 4, built into Windows), APC icon + version info
#   engine\node.exe        Node.js runtime (pass -Node <path to node.exe>; for releases use the official
#                          nodejs.org build, signed by the OpenJS Foundation)
#   app\...                board.js, cloud\core.js, companion\companion.js, page.js, assets.js (logo)
#   README.txt
# The version comes from VERSION in companion.js. -Version and -Out are only for test builds (update tests).
# Prints the zip's SHA-256: the cloud announces it (COMPANION_SHA256) so companions can check the download.
param([Parameter(Mandatory)] [string] $Node, [string] $Logo, [switch] $Dev, [string] $Version, [string] $Out)
$ErrorActionPreference = "Stop"
# Releases must ship the official Node.js. -Dev allows any node.exe for local test builds.
$signature = Get-AuthenticodeSignature $Node
if (-not $Dev -and ($signature.Status -ne "Valid" -or $signature.SignerCertificate.Subject -notmatch "CN=OpenJS Foundation")) {
  throw "node.exe is not the official Node.js (signed by OpenJS Foundation). Use the nodejs.org build, or -Dev for a test build."
}
if (($Version -or $Out) -and -not $Dev) { throw "-Version and -Out are for test builds: add -Dev." }
$here = $PSScriptRoot
$root = Split-Path $here
$source = Get-Content (Join-Path $here "companion.js") -Raw
$codeVersion = [regex]::Match($source, 'const VERSION = "(\d+\.\d+\.\d+)"').Groups[1].Value
if (-not $codeVersion) { throw "VERSION not found in companion.js" }
if (-not $Version) { $Version = $codeVersion }
if (-not $Logo) { $Logo = Join-Path $here "apc-logo.png" }
if (-not (Test-Path $Logo)) { $Logo = Join-Path $root "..\..\outputs\APC-Logo-400.png" }
$dist = if ($Out) { $Out } else { Join-Path $here "dist" }
$out = Join-Path $dist "APC Companion"
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force "$out\engine", "$out\app\cloud", "$out\app\companion" | Out-Null

# Icon: 16-256 px PNG frames from the logo, in one .ico.
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Image]::FromFile((Resolve-Path $Logo))
$frames = foreach ($size in 16, 24, 32, 48, 64, 128, 256) {
  $bitmap = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  $g.InterpolationMode = "HighQualityBicubic"; $g.SmoothingMode = "HighQuality"; $g.PixelOffsetMode = "HighQuality"
  $g.DrawImage($image, 0, 0, $size, $size); $g.Dispose()
  $stream = New-Object System.IO.MemoryStream
  $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png); $bitmap.Dispose()
  , @($size, $stream.ToArray())
}
$image.Dispose()
$icon = Join-Path $here "tray\apc.ico"
$memory = New-Object System.IO.MemoryStream
$writer = New-Object System.IO.BinaryWriter $memory
$writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$frames.Count)
$offset = 6 + 16 * $frames.Count
foreach ($f in $frames) {
  $s = if ($f[0] -ge 256) { 0 } else { $f[0] }
  $writer.Write([byte]$s); $writer.Write([byte]$s); $writer.Write([byte]0); $writer.Write([byte]0)
  $writer.Write([uint16]1); $writer.Write([uint16]32); $writer.Write([uint32]$f[1].Length); $writer.Write([uint32]$offset)
  $offset += $f[1].Length
}
foreach ($f in $frames) { $writer.Write([byte[]]$f[1]) }
$writer.Flush()
for ($try = 1; ; $try++) {   # antivirus may hold the previous icon for a moment
  try { [IO.File]::WriteAllBytes($icon, $memory.ToArray()); break } catch { if ($try -ge 20) { throw }; Start-Sleep 1 }
}

# Tray program, with the version from companion.js.
$versionCs = Join-Path $here "tray\Version.cs"
[IO.File]::WriteAllText($versionCs, @"
// Written by build.ps1 from VERSION in companion.js. Do not edit.
using System.Reflection;
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
[assembly: AssemblyInformationalVersion("$Version")]
"@, (New-Object System.Text.UTF8Encoding $false))
$framework = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
& "$framework\csc.exe" /nologo /target:winexe /optimize+ "/out:$out\APC Companion.exe" "/win32icon:$icon" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll "/r:$framework\System.IO.Compression.dll" "/r:$framework\System.IO.Compression.FileSystem.dll" `
  "$here\tray\Tray.cs" $versionCs
if ($LASTEXITCODE) { throw "csc failed" }

# Engine and app files.
Copy-Item $Node "$out\engine\node.exe"
Copy-Item "$root\board.js" "$out\app\"
Copy-Item "$root\cloud\core.js" "$out\app\cloud\"
Copy-Item "$here\companion.js", "$here\page.js" "$out\app\companion\"
if ($Version -ne $codeVersion) {   # test build with another version number
  $js = "$out\app\companion\companion.js"
  [IO.File]::WriteAllText($js, ((Get-Content $js -Raw) -replace 'const VERSION = "[^"]+"', "const VERSION = `"$Version`""), (New-Object System.Text.UTF8Encoding $false))
}
$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path $Logo)))
[IO.File]::WriteAllText("$out\app\companion\assets.js", "exports.logo = `"$b64`";`n", (New-Object System.Text.UTF8Encoding $false))
Copy-Item "$here\README.txt" "$out\"

$zip = Join-Path $dist "APC-Companion-$Version.zip"
if (Test-Path $zip) { Remove-Item $zip }
# Antivirus may still be scanning the new files: retry for a while.
Add-Type -AssemblyName System.IO.Compression.FileSystem
for ($try = 1; ; $try++) {
  try { [IO.Compression.ZipFile]::CreateFromDirectory($out, $zip, "Optimal", $true); break }
  catch { if (Test-Path $zip) { Remove-Item $zip }; if ($try -ge 20) { throw }; Start-Sleep 3 }
}
"built $out (version $Version)"
"zip   $zip ({0:N1} MB)" -f ((Get-Item $zip).Length / 1MB)
"sha256 " + (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
