param(
    [string]$OutputPath = (Join-Path $PSScriptRoot 'LanRelay.exe')
)

$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The .NET Framework 4.x C# compiler was not found.'
}

$source = Join-Path $PSScriptRoot 'Launcher.cs'
& $compiler /nologo /target:winexe /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll "/out:$OutputPath" $source
if ($LASTEXITCODE -ne 0) { throw "C# compiler returned exit code $LASTEXITCODE." }
