[CmdletBinding()]
param([switch]$NoBrowser, [switch]$Lan)

$arguments = @('restart')
if ($NoBrowser) { $arguments += '--no-browser' }
if ($Lan) { $arguments += '--lan' }
& (Join-Path $PSScriptRoot 'Invoke-CineLibrary.ps1') @arguments
exit $LASTEXITCODE
