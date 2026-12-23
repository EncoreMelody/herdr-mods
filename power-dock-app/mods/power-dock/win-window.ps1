#requires -Version 7.4
param(
    [string]$Action,
    [string]$ProfileDir,
    [int]$ExpectedPid,
    [string]$ExpectedTicks,
    [string]$TargetDisplay = 'auto',
    [int]$PrimaryPid
)

$ErrorActionPreference = 'Stop'
function Get-ProfileProcess {
    $socket = [Net.Sockets.Socket]::new('Unix', 'Stream', 'Unspecified')
    try {
        $address = [IO.Path]::GetFullPath("$ProfileDir/herdr-app.sock")
        $socket.Connect([Net.Sockets.UnixDomainSocketEndPoint]::new($address))
        $buffer = [byte[]]::new(4)
        # SIO_AF_UNIX_GETPEERPID returns the process serving this profile.
        [void]$socket.IOControl(0x58000100, $null, $buffer)
        return Get-Process -Id ([BitConverter]::ToInt32($buffer, 0))
    } finally {
        $socket.Dispose()
    }
}

function Invoke-WindowAction {
    if ($Action -eq 'identify') {
        if (!(Test-Path -LiteralPath "$ProfileDir/herdr-app.sock")) {
            return @{ok=$false; code='COMPANION_NOT_RUNNING'}
        }
        try { $app = Get-ProfileProcess }
        catch [Net.Sockets.SocketException] {
            if ($_.Exception.SocketErrorCode -eq 'ConnectionRefused') {
                return @{ok=$false; code='COMPANION_NOT_RUNNING'}
            }
            throw
        }
        if ($app.ProcessName -ne 'herdr-app') { return @{ok=$false; code='PID_MISMATCH'} }
        return @{ok=$true; pid=$app.Id; startTicks="$($app.StartTime.Ticks)"; executablePath=$app.Path}
    }

    $app = Get-Process -Id $ExpectedPid
    $ticks = "$($app.StartTime.Ticks)"
    if ($app.ProcessName -ne 'herdr-app' -or ($ExpectedTicks -cne $ticks -and
        !($Action -eq 'place' -and !$ExpectedTicks))) {
        return @{ok=$false; code='PID_MISMATCH'}
    }
    if ($Action -eq 'close') {
        $closed = $app.CloseMainWindow()
        return @{ok=$closed; closed=$closed}
    }
    if ($Action -notin 'raise','place') { return @{ok=$false; code='NOT_FOUND'} }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $app.Refresh()
        if ($app.HasExited) { return @{ok=$false; code='PID_MISMATCH'} }
        $handle = $app.MainWindowHandle
        if ($handle -ne [IntPtr]::Zero) {
            try { $peer = Get-ProfileProcess } catch { $peer = $null }
            if ($peer) { break }
        }
        if ($Action -ne 'place' -or $clock.ElapsedMilliseconds -ge 7950) {
            return @{ok=$false; placed=$false; code='WINDOW_NOT_READY'; startTicks=$ticks}
        }
        Start-Sleep -Milliseconds 50
    } while ($true)
    if ($peer.Id -ne $ExpectedPid -or "$($peer.StartTime.Ticks)" -cne $ticks) {
        return @{ok=$false; code='PID_MISMATCH'}
    }
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class PowerDockWindow {
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int cmd);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,IntPtr pid);
 [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from,uint to,bool attach);
 [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
 // Windows refuses the focus to a background process. Sharing the input of the front window allows it.
 // If it still refuses, the window at least goes above the others.
 public static bool Front(IntPtr h) {
  if (SetForegroundWindow(h) && GetForegroundWindow()==h) return true;
  uint me=GetCurrentThreadId(), front=GetWindowThreadProcessId(GetForegroundWindow(),IntPtr.Zero);
  bool joined=front!=0 && front!=me && AttachThreadInput(me,front,true);
  try { BringWindowToTop(h); SetForegroundWindow(h); }
  finally { if (joined) AttachThreadInput(me,front,false); }
  if (GetForegroundWindow()==h) return true;
  SetWindowPos(h,(IntPtr)(-1),0,0,0,0,0x13);
  SetWindowPos(h,(IntPtr)(-2),0,0,0,0,0x13);
  return false;
 }
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
}
"@
    if ($Action -eq 'raise') {
        if ([PowerDockWindow]::IsIconic($handle)) { [void][PowerDockWindow]::ShowWindow($handle,9) }
        $raised = [PowerDockWindow]::Front($handle)
        return @{ok=$raised; raised=$raised}
    }
    if ($TargetDisplay -eq 'last') {
        # Herdr opened the window where it was the last time.
        if ([PowerDockWindow]::IsIconic($handle)) { [void][PowerDockWindow]::ShowWindow($handle,9) }
        return @{ok=$true; placed=$true; front=[PowerDockWindow]::Front($handle); startTicks=$ticks}
    }
    Add-Type -AssemblyName System.Windows.Forms
    $previous = [PowerDockWindow]::SetThreadDpiAwarenessContext(-4)
    try {
        # Not the display of the main window: the two windows must not cover each other.
        $main = if ($PrimaryPid) { (Get-Process -Id $PrimaryPid -ErrorAction SilentlyContinue).MainWindowHandle }
        $used = if ($main) { [Windows.Forms.Screen]::FromHandle($main).DeviceName }
        $secondary = [Windows.Forms.Screen]::AllScreens | Where-Object { $_.DeviceName -ne $used } | Sort-Object Primary
        if ($TargetDisplay -ne 'secondary') {
            $monitor = $secondary | Where-Object { $_.Bounds.Height -gt $_.Bounds.Width } | Select-Object -First 1
        }
        if (!$monitor) { $monitor = $secondary | Select-Object -First 1 }
        if (!$monitor) { $monitor = [Windows.Forms.Screen]::PrimaryScreen }
        $placed = $false
        if ($monitor) {
            $area = $monitor.WorkingArea
            [void][PowerDockWindow]::ShowWindow($handle,9)
            $placed = [PowerDockWindow]::SetWindowPos($handle,0,$area.X+20,$area.Y+20,$area.Width-40,$area.Height-40,0x14)
            if ($placed) { [void][PowerDockWindow]::ShowWindow($handle,3) }
        }
        $front = $placed -and [PowerDockWindow]::Front($handle)
        return @{ok=$placed; placed=$placed; front=$front; deviceName=$monitor.DeviceName; startTicks=$ticks}
    } finally {
        [void][PowerDockWindow]::SetThreadDpiAwarenessContext($previous)
    }
}

try { Invoke-WindowAction | ConvertTo-Json -Compress }
catch { @{ok=$false; code=if ($Action -eq 'place') {'WINDOW_NOT_READY'} else {'PID_MISMATCH'}} | ConvertTo-Json -Compress }
