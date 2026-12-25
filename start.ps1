$ErrorActionPreference = 'Stop'
# Forward only explicit options, keeping a fresh workspace empty.
& (Join-Path $PSScriptRoot 'start.bat') @args
exit $LASTEXITCODE
