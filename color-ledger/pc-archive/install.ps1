$ErrorActionPreference = 'Stop'
$archiveFolder = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Color Ledger\Archive'
$installFolder = Join-Path $archiveFolder 'program'
New-Item -ItemType Directory -Path $installFolder,$archiveFolder -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'archive.py') -Destination (Join-Path $installFolder 'archive.py') -Force
$pythonPath = (& py -3 -c 'import sys; print(sys.executable)').Trim()
$pythonwPath = Join-Path (Split-Path $pythonPath) 'pythonw.exe'
if (-not (Test-Path -LiteralPath $pythonwPath)) { throw 'pythonw.exe is required for quiet scheduled runs.' }
& $pythonPath (Join-Path $installFolder 'archive.py') init
if ($LASTEXITCODE -ne 0) { throw 'Archive initialization failed.' }

$action = New-ScheduledTaskAction -Execute $pythonwPath -Argument ('"' + (Join-Path $installFolder 'archive.py') + '" sync')
$triggers = @((New-ScheduledTaskTrigger -Daily -At '9:00 PM'),(New-ScheduledTaskTrigger -AtLogOn -User ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)))
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -Priority 7 -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 30)
$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$task = New-ScheduledTask -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Description 'Download Color Ledger improvement summaries into the local SQLite archive. No inbound listener. Runs while this Windows user is logged in.'
Register-ScheduledTask -TaskName 'Color Ledger - Daily PC Archive' -InputObject $task -Force | Out-Null

$shell = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$view = $shell.CreateShortcut((Join-Path $desktop 'Color Ledger Archive.lnk'))
$view.TargetPath = Join-Path $archiveFolder 'index.html'
$view.WorkingDirectory = $archiveFolder
$view.Description = 'View the local Color Ledger reports and CSV export'
$view.Save()
$sync = $shell.CreateShortcut((Join-Path $archiveFolder 'Sync Now.lnk'))
$sync.TargetPath = $pythonwPath
$sync.Arguments = '"' + (Join-Path $installFolder 'archive.py') + '" sync'
$sync.WorkingDirectory = $installFolder
$sync.Description = 'Download new summaries and refresh this archive page'
$sync.WindowStyle = 7
$sync.Save()
Write-Output ('Installed archive: ' + $archiveFolder)
Get-ScheduledTask -TaskName 'Color Ledger - Daily PC Archive' | Select-Object TaskName,State
