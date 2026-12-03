$python = Join-Path (Split-Path $PSScriptRoot -Parent) '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    [Console]::Error.WriteLine("Project interpreter is missing: $python")
    exit 1
}

& $python -B (Join-Path $PSScriptRoot 'cinelibrary_launch.py') @args
exit $LASTEXITCODE
