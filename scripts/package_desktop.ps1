$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$source = Join-Path $projectRoot 'build\desktop-build\library_desktop.exe'
$appName = -join ([char[]](0x56FE,0x4E66,0x501F,0x9605,0x7BA1,0x7406))
$destination = Join-Path $projectRoot ($appName + '.exe')
if (-not (Test-Path -LiteralPath $source)) { throw 'Build library_desktop first.' }
Copy-Item -LiteralPath $source -Destination $destination -Force
Write-Host ('Desktop executable: ' + $destination)
Write-Host 'Data: build\data\library.txt (shared with the current project)'
Write-Host 'Keep the executable inside this project folder, alongside ui-prototype.'
