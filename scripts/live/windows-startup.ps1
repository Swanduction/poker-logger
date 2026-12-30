<#
Keeps this WSL distribution running from the moment you sign in to Windows, so that the
live app's service in it runs too. It registers a scheduled task for your own account; no
administrator is needed.

  powershell.exe -ExecutionPolicy Bypass -File <path> -Print    shows the task, changes nothing
  powershell.exe -ExecutionPolicy Bypass -File <path>           registers the task and starts it
  powershell.exe -ExecutionPolicy Bypass -File <path> -Remove   ends the task and removes it

-Distribution names the distribution; by default it is the one this script's own path
(\\wsl.localhost\<distribution>\...) is in. -TaskName names the task.
#>
[CmdletBinding(DefaultParameterSetName = 'Register')]
param(
    [Parameter(ParameterSetName = 'Print', Mandatory)][switch]$Print,
    [Parameter(ParameterSetName = 'Remove', Mandatory)][switch]$Remove,
    [string]$Distribution,
    [string]$TaskName = 'Poker Logger WSL'
)
$ErrorActionPreference = 'Stop'

if ($Remove) {
    Stop-ScheduledTask -TaskName $TaskName
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    "Removed the task '$TaskName'."
    return
}

if (-not $Distribution) {
    if ($PSScriptRoot -notmatch '^\\\\wsl(\.localhost|\$)\\([^\\]+)\\') {
        throw "Can't tell the distribution from $PSScriptRoot. Name it with -Distribution (wsl -l lists them)."
    }
    $Distribution = $Matches[2]
}

# The distribution stays up while a command started from Windows runs in it; its own
# services don't count. conhost --headless runs that command without a window.
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" `
    -Argument "--headless wsl.exe --distribution `"$Distribution`" --exec sleep infinity"

# At sign-in, and every 5 minutes after that: a no-op while the task runs (IgnoreNew), and
# a restart when it has ended, as after `wsl --shutdown`. Restart-on-failure can't do this:
# conhost exits 0 however the command ended.
$user = "$env:USERDOMAIN\$env:USERNAME"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$trigger.Repetition = (New-ScheduledTaskTrigger -Once -At (Get-Date) `
        -RepetitionInterval (New-TimeSpan -Minutes 5)).Repetition

$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$task = New-ScheduledTask -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description 'Keeps WSL running for the live Poker Logger app.'

if ($Print) {
    # Read back from the task itself, so this is what registering it would use.
    [pscustomobject][ordered]@{
        'Task'                        = $TaskName
        'Runs'                        = "$($task.Actions[0].Execute) $($task.Actions[0].Arguments)"
        'As'                          = "$($task.Principal.UserId) ($($task.Principal.LogonType), $($task.Principal.RunLevel))"
        'Trigger'                     = "$($task.Triggers[0].CimClass.CimClassName) of $($task.Triggers[0].UserId)"
        'Then again every'            = $task.Triggers[0].Repetition.Interval
        'If already running'          = $task.Settings.MultipleInstances
        'Time limit (PT0S is none)'   = $task.Settings.ExecutionTimeLimit
        'Kept from starting on battery' = $task.Settings.DisallowStartIfOnBatteries
        'Stopped when going on battery' = $task.Settings.StopIfGoingOnBatteries
    } | Format-List
    'Nothing was registered or changed.'
    return
}

$null = Register-ScheduledTask -TaskName $TaskName -InputObject $task -Force
Start-ScheduledTask -TaskName $TaskName
"Registered and started the task '$TaskName' for the distribution $Distribution."
