# After UI changes, run bun install --frozen-lockfile and bun run build in web/ first.
[CmdletBinding()]
param(
    [string]$Python = (Join-Path $PSScriptRoot '.venv\Scripts\python.exe')
)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    foreach ($file in 'docs\assets\app-icon.ico', 'cram_coach\static\index.html',
                     'cram_coach\static\favicon.ico', 'cram_coach\glossary.tsv') {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "Missing application resource: $file"
        }
    }
    & $Python -c 'import PyInstaller, fsrs, genanki, tzlocal, PIL, pypdfium2, pypdf, docx, pptx'
    if ($LASTEXITCODE) {
        throw 'Install the project and PyInstaller 6 in the selected Python environment.'
    }
    & $Python -m PyInstaller --noconfirm --distpath dist --workpath build\pyinstaller packaging\naiwa-coach.spec
    if ($LASTEXITCODE) { throw 'PyInstaller failed.' }
    Get-Item -LiteralPath '.\dist\NaiWa-Coach.exe'
} finally {
    Pop-Location
}
