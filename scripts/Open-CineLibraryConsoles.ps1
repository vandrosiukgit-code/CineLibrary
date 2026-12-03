[CmdletBinding()]
param([ValidateSet('Backend', 'Desktop', 'Phone')][string]$Server)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

if ($Server) {
    $Host.UI.RawUI.WindowTitle = "CineLibrary - $Server"

    if ($Server -eq 'Backend') {
        Set-Location -LiteralPath (Join-Path $root 'backend')
        $python = Join-Path $root '.venv\Scripts\python.exe'
        & $python -B -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
        return
    }

    Set-Location -LiteralPath (Join-Path $root 'frontend')
    $vite = Join-Path $PWD.Path 'node_modules\vite\bin\vite.js'
    if ($Server -eq 'Desktop') {
        & node.exe $vite --host localhost --port 5173 --strictPort --open
        return
    }

    & npm.cmd run build
    if ($LASTEXITCODE -eq 0) {
        & node.exe $vite preview --host 0.0.0.0 --port 4173 --strictPort
    }
    return
}

try {
    $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    $busyPorts = @(8000, 5173, 4173 | Where-Object { $_ -in $listeners.Port })
    if ($busyPorts.Count) {
        throw "Ports already in use: $($busyPorts -join ', '). Close the previous CineLibrary windows or stop the background launch before retrying."
    }

    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
    foreach ($name in 'Backend', 'Desktop', 'Phone') {
        $arguments = '"{0}" -NoProfile -NoExit -File "{1}" -Server {2}' -f $powershell, $PSCommandPath, $name
        Start-Process -FilePath $conhost -ArgumentList $arguments -WorkingDirectory $root -WindowStyle Normal
    }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'CineLibrary', 'OK', 'Error')
    exit 1
}
