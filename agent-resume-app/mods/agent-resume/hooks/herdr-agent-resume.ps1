# Agent hook for the Herdr app mod "agent-resume" (Windows, PowerShell 5.1 or 7).
#
# It writes the session of a coding agent on its herdr-core terminal as labels:
#   resume.agent   = the agent: claude or agy
#   resume.session = the session id
#   resume.pid     = the pid of the shell that runs the agent now
#   resume.args    = the flags of the agent command (for example --model opus)
#   resume.hold    = a flag that limits the agent and could not be kept: the mod does not
#                    resume this session on its own (empty: nothing is missing)
#   resume.tried   = (removed) the mark of an earlier resume attempt
# After a reboot, herdr-core gives the terminal a new shell with a new pid.
# The mod sees the different pid and types the resume command of the agent in the shell.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File <this file> <agent> <start|end>
#   Claude Code: SessionStart -> "claude start", SessionEnd -> "claude end"
#   Antigravity: SessionStart -> "agy start"
# OpenCode uses its own TUI plugin (herdr-agent-resume-opencode.js).
# Codex has no hook: Codex runs its hooks in a shared background daemon, which has the
# environment of the terminal that started the daemon, not of the terminal of the session.
# The mod reads the Codex session files (~/.codex/sessions) instead.

param([string]$Agent = "", [string]$Action = "")

# The agents. proc: the process name or the script path of the agent.
# oneShot: flags or subcommands of a run with no interactive session (never recorded).
# drop: session flags that the mod adds again (with their value, if they have one).
# Only known flags are kept. A flag that is not in flags, values or lists is left out.
# flags: flags with no value. values: flags with 1 value. lists: flags with 1 or more values.
# skip: flags with a value that is not kept (the value can look like a flag).
# limits: flags that limit the agent. If one is given and cannot be kept, resume.hold names it.
$Agents = @{
    claude = @{
        proc    = '^claude(\.exe)?$'
        script  = '[\\/]@anthropic-ai[\\/]claude-code[\\/]'
        oneShot = @('-p', '--print')
        drop    = @('--resume', '-r', '--continue', '-c', '--session-id', '--fork-session', '--from-pr')
        flags   = @('--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--strict-mcp-config', '--safe-mode', '--restricted', '--bare', '--disable-slash-commands', '--verbose', '--ide', '--chrome', '--no-chrome', '--brief', '--ax-screen-reader')
        values  = @('--model', '--permission-mode', '--effort', '--agent', '--settings', '--fallback-model', '--setting-sources', '--plugin-dir', '--autocompact')
        lists   = @('--add-dir', '--mcp-config', '--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools', '--tools', '--betas')
        skip    = @('-n', '--name', '--append-system-prompt', '--system-prompt', '--agents', '--json-schema', '--debug-file', '--plugin-url', '--file', '--environment', '--max-budget-usd')
        limits  = @('--settings', '--setting-sources', '--disallowedTools', '--disallowed-tools', '--tools', '--strict-mcp-config', '--safe-mode', '--restricted', '--bare', '--disable-slash-commands', '--permission-mode')
    }
    agy = @{
        proc    = '^agy(\.exe)?$'
        script  = $null
        oneShot = @('-p', '--print', '--prompt')
        drop    = @('-c', '--continue', '--conversation', '-r', '--resume')
        flags   = @('--dangerously-skip-permissions', '--sandbox')
        values  = @('--model', '--mode', '--effort', '--agent', '--project', '--settings', '--add-dir', '--log-file')
        lists   = @()
        skip    = @('-i', '--prompt-interactive', '--json-schema', '--input-format', '--output-format', '--print-timeout')
        limits  = @('--settings', '--sandbox', '--mode')
    }
}

$def = $Agents[$Agent]
if ($null -eq $def) { exit 0 }

# Only terminals of herdr-core have this variable.
$terminal = $env:HC_TERMINAL_ID
if ([string]::IsNullOrWhiteSpace($terminal)) { exit 0 }

# The hc program of herdr-core: from the PATH, else from the folder of the Windows
# installer (%LOCALAPPDATA%\Programs\herdr-core), which the installer does not add to the PATH.
$hc = Get-Command hc -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
if (-not $hc -and $env:LOCALAPPDATA) {
    $installed = Join-Path $env:LOCALAPPDATA 'Programs\herdr-core\hc.exe'
    if (Test-Path -LiteralPath $installed) { $hc = $installed }
}
if (-not $hc) { exit 0 }

# Read the hook input as UTF-8 bytes.
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8)
$text = $reader.ReadToEnd()
try {
    $payload = if ([string]::IsNullOrWhiteSpace($text)) { $null } else { $text | ConvertFrom-Json }
} catch {
    exit 0
}
if ($null -eq $payload) { exit 0 }

# Claude: snake_case. Antigravity: camelCase.
$sessionId = @($payload.session_id, $payload.sessionId, $payload.conversationId) |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 1
if ([string]::IsNullOrWhiteSpace($sessionId)) { exit 0 }
if ($sessionId -notmatch '^[A-Za-z0-9_-]+$') { exit 0 }

# Sub-agents share the terminal of the main session. Do not record them.
if (-not [string]::IsNullOrWhiteSpace($payload.agent_id)) { exit 0 }

# The command line of the agent process above this hook.
function Get-AgentCommandLine {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -ErrorAction SilentlyContinue
    for ($i = 0; $i -lt 10 -and $null -ne $proc; $i++) {
        if ($proc.Name -match $def.proc) { return $proc.CommandLine }
        if ($def.script -and $proc.CommandLine -match $def.script) { return $proc.CommandLine }
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)" -ErrorAction SilentlyContinue
    }
    return $null
}

# The words of a Windows command line, by the rules of CommandLineToArgvW: in a quoted word
# \" is a quote of the text, not the end of the word. The text of a prompt stays 1 word.
function Split-CommandLine([string]$line) {
    $words = New-Object System.Collections.Generic.List[string]
    $i = 0
    $first = $true
    while ($i -lt $line.Length) {
        while ($i -lt $line.Length -and " `t".IndexOf($line[$i]) -ge 0) { $i++ }
        if ($i -ge $line.Length) { break }
        $word = New-Object System.Text.StringBuilder
        $quoted = $false
        while ($i -lt $line.Length) {
            $c = $line[$i]
            if (-not $quoted -and " `t".IndexOf($c) -ge 0) { break }
            if ($c -eq '\' -and -not $first) {
                $n = 0
                while ($i -lt $line.Length -and $line[$i] -eq '\') { $n++; $i++ }
                if ($i -lt $line.Length -and $line[$i] -eq '"') {
                    [void]$word.Append('\', [Math]::Floor($n / 2))
                    if ($n % 2 -eq 1) { [void]$word.Append('"'); $i++ }
                } else {
                    [void]$word.Append('\', $n)
                }
                continue
            }
            if ($c -eq '"') {
                if ($quoted -and -not $first -and $i + 1 -lt $line.Length -and $line[$i + 1] -eq '"') {
                    [void]$word.Append('"')
                    $i += 2
                    continue
                }
                $quoted = -not $quoted
                $i++
                continue
            }
            [void]$word.Append($c)
            $i++
        }
        $words.Add($word.ToString())
        $first = $false
    }
    return , $words.ToArray()
}

# The arguments after the agent program (skips "node" and the script path of a node install).
function Get-AgentArguments([string]$commandLine) {
    $tokens = Split-CommandLine $commandLine
    for ($i = 0; $i -lt $tokens.Count; $i++) {
        $leaf = ($tokens[$i] -split '[\\/]')[-1]
        if ($leaf -match $def.proc -or ($def.script -and $tokens[$i] -match $def.script)) {
            return @($tokens | Select-Object -Skip ($i + 1))
        }
    }
    return @($tokens | Select-Object -Skip 1)
}

# Keep the known flags that change how the agent runs. Drop the session flags, every other flag
# and any prompt text. Returns @{ args; hold }: the flags to type again, and the first flag that
# limits the agent and could not be kept (its value has a space or another unsafe character).
function Get-ResumeArgs([string[]]$tokens) {
    $keep = New-Object System.Collections.Generic.List[string]
    $hold = ''
    # ASCII only: the mod types these words in a shell without quotes.
    $safe = '^[A-Za-z0-9_.:/\\=][A-Za-z0-9_.:/\\=-]*$'
    for ($i = 0; $i -lt $tokens.Count; $i++) {
        $tok = $tokens[$i]
        if ($tok -eq '--') { break }
        if ($tok -notmatch '^-') { continue }
        $name, $inline = $tok -split '=', 2
        # agy takes a long flag with 1 dash too (-model).
        if ($Agent -eq 'agy' -and $name -match '^-[^-]{2}') { $name = "-$name" }
        $next = if ($i + 1 -lt $tokens.Count) { $tokens[$i + 1] } else { $null }
        if ($def.drop -ccontains $name) {
            # Skip the value of a session flag (for example --resume <id>).
            if ($null -eq $inline -and $null -ne $next -and $next -notmatch '^-') { $i++ }
            continue
        }
        if ($def.skip -ccontains $name) {
            if ($null -eq $inline) { $i++ }
            continue
        }
        $ok = $false
        if ($def.flags -ccontains $name) {
            if ($null -eq $inline) { $keep.Add($name); $ok = $true }
            elseif ($inline -match '^(true|false)$') { $keep.Add("$name=$inline"); $ok = $true }
        } elseif ($def.values -ccontains $name -or ($def.lists -ccontains $name -and $null -ne $inline)) {
            $value = if ($null -ne $inline) { $inline } else { $i++; $next }
            if ("$value" -match $safe) { $keep.Add("$name=$value"); $ok = $true }
        } elseif ($def.lists -ccontains $name) {
            $list = New-Object System.Collections.Generic.List[string]
            while ($i + 1 -lt $tokens.Count -and $tokens[$i + 1] -notmatch '^-') { $i++; $list.Add($tokens[$i]) }
            if ($list.Count -gt 0 -and @($list | Where-Object { $_ -notmatch $safe }).Count -eq 0) {
                foreach ($value in $list) { $keep.Add("$name=$value") }
                $ok = $true
            }
        } else { continue }
        if (-not $ok -and -not $hold -and $def.limits -ccontains $name) { $hold = $name }
    }
    return @{ args = ($keep -join ' '); hold = $hold }
}

# Run hc and decode stdout as UTF-8 directly, without mutating [Console]::OutputEncoding
# (which fails when no console is attached and changes a shared console's code page).
function Get-TerminalInfo([string]$hcPath, [string]$term) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $hcPath
    $quoted = $term -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
    $psi.Arguments = "get `"$quoted`" --json"
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $proc = $null
    try {
        $proc = [System.Diagnostics.Process]::Start($psi)
        $errTask = $proc.StandardError.ReadToEndAsync()
        $out = $proc.StandardOutput.ReadToEnd()
        $proc.WaitForExit()
        $null = $errTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($out)) { return $null }
        return ($out | ConvertFrom-Json -ErrorAction Stop)
    } finally {
        if ($null -ne $proc) { $proc.Dispose() }
    }
}

try {
    $info = Get-TerminalInfo $hc $terminal
} catch {
    exit 0
}
if ($null -eq $info) { exit 0 }

if ($Action -eq "start") {
    $commandLine = Get-AgentCommandLine
    if ($null -eq $commandLine) { exit 0 }
    $tokens = Get-AgentArguments $commandLine
    # A one-shot run (claude -p, agy -p) is often a script or another agent. Do not record it.
    # A one-shot flag counts anywhere. A one-shot word counts only as the first word that is not a flag.
    $firstWord = $null
    for ($i = 0; $i -lt $tokens.Count; $i++) {
        $tok = $tokens[$i]
        if ($tok -match '^-') {
            if ($tok -eq '--') { break }
            if ($def.oneShot -ccontains (($tok -split '=', 2)[0])) { exit 0 }
            if (($def.values + $def.skip) -ccontains $tok) { $i++ }
            continue
        }
        if ($null -eq $firstWord) { $firstWord = $tok }
    }
    if ($null -ne $firstWord -and $def.oneShot -contains $firstWord) { exit 0 }
    $kept = Get-ResumeArgs $tokens
    & $hc label $terminal "resume.agent=$Agent" "resume.session=$sessionId" "resume.pid=$($info.pid)" "resume.args=$($kept.args)" "resume.hold=$($kept.hold)" "resume.tried=" 2>$null | Out-Null
    exit 0
}

if ($Action -eq "end") {
    # Claude Code only. Remove the labels only when the person exits the agent.
    # "other" can be a Windows shutdown: keep the labels for the resume.
    # "clear" starts a new session: the next SessionStart replaces the labels.
    $reason = "$($payload.reason)"
    if ($reason -ne "prompt_input_exit" -and $reason -ne "logout") { exit 0 }
    if ($info.labels.'resume.session' -ne $sessionId) { exit 0 }
    & $hc label $terminal "resume.agent=" "resume.session=" "resume.pid=" "resume.args=" "resume.hold=" "resume.tried=" 2>$null | Out-Null
    exit 0
}
