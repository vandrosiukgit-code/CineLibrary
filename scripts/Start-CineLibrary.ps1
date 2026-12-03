[CmdletBinding()]
param([switch]$NoBrowser, [switch]$Lan, [switch]$ShowError)

$arguments = @('start')
if ($NoBrowser) { $arguments += '--no-browser' }
if ($Lan) { $arguments += '--lan' }
$invokeScript = Join-Path $PSScriptRoot 'Invoke-CineLibrary.ps1'
if ($ShowError) {
    $output = & $invokeScript @arguments 2>&1
    $result = $LASTEXITCODE
    if ($result -ne 0) {
        Add-Type -AssemblyName System.Windows.Forms
        $logs = Join-Path (Split-Path $PSScriptRoot -Parent) 'logs\local-launch'
        $message = "CineLibrary could not start.`n`n$($output -join "`n")`n`nLogs: $logs"
        [void][System.Windows.Forms.MessageBox]::Show(
            $message, 'CineLibrary', 'OK', 'Error'
        )
    }
    exit $result
}

& $invokeScript @arguments
exit $LASTEXITCODE
