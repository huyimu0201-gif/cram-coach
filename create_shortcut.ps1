[CmdletBinding()]
param(
    [string]$Destination = [Environment]::GetFolderPath('DesktopDirectory'),
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot 'start.bat'
$icon = Join-Path $PSScriptRoot 'docs\assets\app-icon.ico'
foreach ($file in $launcher, $icon) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw "Missing shortcut resource: $file"
    }
}
$directory = Get-Item -LiteralPath $Destination
if (-not $directory.PSIsContainer) { throw 'Choose a destination directory.' }
$path = Join-Path $directory.FullName 'NaiWa Coach 5.0.lnk'
if ((Test-Path -LiteralPath $path) -and -not $Force) {
    throw 'Shortcut already exists. Use -Force to replace it.'
}

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($path)
$shortcut.TargetPath = $launcher
$shortcut.Arguments = ''
$shortcut.WorkingDirectory = $PSScriptRoot
$shortcut.IconLocation = "$icon,0"
$shortcut.Description = 'NaiWa Coach 5.0'
$shortcut.Save()
Get-Item -LiteralPath $path
