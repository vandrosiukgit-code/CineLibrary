[CmdletBinding()]
param([string]$DestinationDirectory = [Environment]::GetFolderPath('DesktopDirectory'))

$ErrorActionPreference = 'Stop'
if (-not $DestinationDirectory -or -not (Test-Path -LiteralPath $DestinationDirectory -PathType Container)) {
    throw 'The shortcut destination directory is unavailable.'
}

$shortcutPath = Join-Path (Resolve-Path -LiteralPath $DestinationDirectory).ProviderPath 'CineLibrary.lnk'
$launcher = Join-Path $PSScriptRoot 'Open-CineLibraryConsoles.ps1'
$target = Join-Path $PSHOME 'powershell.exe'
if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
    $target = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
}
$arguments = '-NoProfile -WindowStyle Hidden -File "{0}"' -f $launcher
$legacyLauncher = Join-Path $PSScriptRoot 'Start-CineLibrary.ps1'
$legacyArguments = '-NoProfile -WindowStyle Hidden -File "{0}" -ShowError' -f $legacyLauncher
$workingDirectory = Split-Path $PSScriptRoot -Parent

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
if (Test-Path -LiteralPath $shortcutPath) {
    if ($shortcut.TargetPath -ne $target -or $shortcut.WorkingDirectory -ne $workingDirectory -or
        $shortcut.Arguments -notin @($arguments, $legacyArguments)) {
        throw "A different shortcut already exists: $shortcutPath"
    }
}
if (-not (Test-Path -LiteralPath $shortcutPath) -or $shortcut.Arguments -eq $legacyArguments) {
    $shortcut.TargetPath = $target
    $shortcut.Arguments = $arguments
    $shortcut.WorkingDirectory = $workingDirectory
    $shortcut.Description = 'CineLibrary local application'
    $shortcut.Save()
}
Write-Output $shortcutPath
