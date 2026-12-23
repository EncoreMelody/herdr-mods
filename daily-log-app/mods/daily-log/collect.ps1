# daily-log collector: the agent sessions and the Git work of 1 day on this machine.
#
# The mod runs this script with exec (1 run for each refresh) and parses the JSON that it prints:
#   { sessions: [...], folders: [{ folder, top }], repos: [...] }
# It reads only the start and the end of each session file: some lines of a Claude Code session
# are larger than 1 MB. It runs `git log` only in a repository whose reflogs changed in the day.
param(
  [long]$Start,          # start of the day, Unix ms
  [long]$End,            # end of the day, Unix ms
  [string]$Today = "0",  # "1": also read the uncommitted changes (Git keeps no past working-tree state)
  [string]$Folders = ""  # base64 of a JSON array of more folders to check (the repo-launcher repositories)
)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$startDt = [DateTimeOffset]::FromUnixTimeMilliseconds($Start).LocalDateTime
$endDt = [DateTimeOffset]::FromUnixTimeMilliseconds($End).LocalDateTime
$userHome = [Environment]::GetFolderPath('UserProfile')

# The first (or the last) string value of a JSON key in a line, decoded. A regex, not a JSON parse:
# the lines can be very large, and only a few keys are necessary.
function Get-Str([string]$text, [string]$name, [switch]$Last) {
  if (-not $text) { return $null }
  $ms = [regex]::Matches($text, '"' + $name + '":"((?:[^"\\]|\\.)*)"')
  if ($ms.Count -eq 0) { return $null }
  $raw = if ($Last) { $ms[$ms.Count - 1].Groups[1].Value } else { $ms[0].Groups[1].Value }
  # Not ConvertFrom-Json: it turns a text that looks like a date into a date, and the culture of the
  # machine (dd/MM) then changes it. Regex.Unescape decodes the JSON escapes (\" \\ \/ \n \uXXXX).
  try { return [regex]::Unescape($raw) } catch { return $raw }
}

$clock = [Diagnostics.Stopwatch]::StartNew()
function Step([string]$name) {
  if ($env:DAILY_LOG_DEBUG) { [Console]::Error.WriteLine("$name $($clock.ElapsedMilliseconds) ms") }
}

# A part of a file as text: the first $bytes (-Head) or the last $bytes. A session file of many MB
# then costs little. The cut line at the edge of the part does not match the patterns below.
function Read-Part([string]$path, [int]$bytes, [switch]$Head) {
  $fs = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite,Delete')
  try {
    $len = $fs.Length
    $from = if ($Head) { 0 } else { [Math]::Max(0, $len - $bytes) }
    [void]$fs.Seek($from, 'Begin')
    $buf = [byte[]]::new([Math]::Min($bytes, $len - $from))
    $read = 0
    while ($read -lt $buf.Length) { $n = $fs.Read($buf, $read, $buf.Length - $read); if ($n -le 0) { break }; $read += $n }
    return [Text.Encoding]::UTF8.GetString($buf, 0, $read)
  } finally { $fs.Dispose() }
}

function Decode([string]$raw) {
  if ($null -eq $raw) { return $null }
  # Not ConvertFrom-Json: it turns a text that looks like a date into a date, and the culture of the
  # machine (dd/MM) then changes it. Regex.Unescape decodes the JSON escapes (\" \\ \/ \n \uXXXX).
  try { return [regex]::Unescape($raw) } catch { return $raw }
}

# The keys of a session line itself. Inside a message every quote is escaped (\"), so a plain search
# for '","sessionId":"' finds only the keys of a line. String searches, not regex: the text is MBs.
$O = [StringComparison]::Ordinal
$rxPlace = [regex]::new('"cwd":"((?:[^"\\]|\\.)*)","sessionId":"[^"]*","version":"[^"]*","gitBranch":"((?:[^"\\]|\\.)*)"')
$rxTime = [regex]::new('"uuid":"[0-9a-f-]{36}","timestamp":"([^"]+)"')

# The line that starts at $i (up to $max characters).
function Line-At([string]$t, [int]$i, [int]$max = 200000) {
  $nl = $t.IndexOf("`n", $i, $O)
  $e = if ($nl -lt 0) { $t.Length } else { $nl }
  return $t.Substring($i, [Math]::Min($e - $i, $max))
}
# The text around $i: the keys of a line are near each other.
function Near([string]$t, [int]$i) {
  $a = [Math]::Max(0, $i - 1500)
  return $t.Substring($a, [Math]::Min($t.Length, $i + 600) - $a)
}
# The value of a key in the last line that starts with $start, or null.
function Last-Line-Value([string]$t, [string]$start, [string]$key) {
  $i = $t.LastIndexOf($start, $O)
  if ($i -lt 0) { return $null }
  return Get-Str (Line-At $t $i) $key
}
# The first (or the last) timestamp of a line of the session.
function Find-Time([string]$t, [switch]$Last) {
  $i = if ($Last) { $t.LastIndexOf('","timestamp":"', $O) } else { $t.IndexOf('","timestamp":"', $O) }
  while ($i -ge 0) {
    $m = $rxTime.Match((Near $t $i))
    if ($m.Success) { return $m.Groups[1].Value }
    $i = if ($Last) { if ($i -eq 0) { -1 } else { $t.LastIndexOf('","timestamp":"', $i - 1, $O) } } else { $t.IndexOf('","timestamp":"', $i + 1, $O) }
  }
  return $null
}
# The folder and the branch of the last line of the session that has them.
function Find-Place([string]$t) {
  $i = $t.LastIndexOf('","sessionId":"', $O)
  while ($i -ge 0) {
    $ms = $rxPlace.Matches((Near $t $i))
    if ($ms.Count) { return $ms[$ms.Count - 1] }
    $i = if ($i -eq 0) { -1 } else { $t.LastIndexOf('","sessionId":"', $i - 1, $O) }
  }
  return $null
}

$rxCodexUser = [regex]::new('"role":"user","content":\[\{"type":"input_text","text":"((?:[^"\\]|\\.)*)"')
$rxCodexOld = [regex]::new('"type":"user_message","message":"((?:[^"\\]|\\.)*)"')
# The last user message of a Codex session that the person wrote (not AGENTS.md or a <context> block).
function Last-Codex-Prompt([string]$t) {
  $ms = $rxCodexUser.Matches($t)
  for ($k = $ms.Count - 1; $k -ge 0; $k--) {
    $v = Decode $ms[$k].Groups[1].Value
    if ($v -and -not $v.StartsWith('# AGENTS.md') -and -not $v.TrimStart().StartsWith('<')) { return $v }
  }
  return $null
}

function To-Ms([string]$iso, [datetime]$fallback) {
  if ($iso) { try { return [DateTimeOffset]::Parse($iso).ToUnixTimeMilliseconds() } catch {} }
  return ([DateTimeOffset]$fallback).ToUnixTimeMilliseconds()
}

$sessions = [System.Collections.Generic.List[object]]::new()

# --- Claude Code: ~/.claude/projects/<project>/<session>.jsonl (subagents are in subfolders) ---
$claudeRoot = Join-Path $userHome '.claude/projects'
if (Test-Path -LiteralPath $claudeRoot) {
  foreach ($dir in Get-ChildItem -LiteralPath $claudeRoot -Directory) {
    foreach ($f in Get-ChildItem -LiteralPath $dir.FullName -File -Filter '*.jsonl') {
      # Changed before the day, or made after it: no activity in the day. The 2nd test keeps a past day
      # fast: without it, every session file changed since that day is read. CreationTime is the time
      # of birth only on Windows (Linux can give the last change): elsewhere the first time in the file.
      if ($f.LastWriteTime -lt $startDt -or ($IsWindows -and $f.CreationTime -ge $endDt)) { continue }
      $head = Read-Part $f.FullName 512KB -Head
      $firstTs = Find-Time $head
      if ($firstTs -and (To-Ms $firstTs $f.LastWriteTime) -ge $End) { continue }
      # Claude Code writes its ai-title and last-prompt lines again every few turns, near the end.
      $tail = Read-Part $f.FullName 4MB
      $title = Last-Line-Value $tail '{"type":"ai-title"' 'aiTitle'
      $prompt = Last-Line-Value $tail '{"type":"last-prompt"' 'lastPrompt'
      $prs = @()
      $i = $tail.IndexOf('{"type":"pr-link"', $O)
      while ($i -ge 0) {
        $v = Get-Str (Line-At $tail $i) 'prUrl'
        if ($v -and $prs -notcontains $v) { $prs += $v }
        $i = $tail.IndexOf('{"type":"pr-link"', $i + 1, $O)
      }
      $lastTs = Find-Time $tail -Last
      $m = Find-Place $tail
      if (-not $m) { $m = Find-Place $head }
      $cwd = if ($m) { Decode $m.Groups[1].Value } else { $null }
      $branch = if ($m) { Decode $m.Groups[2].Value } else { $null }
      $entry = if ($head -match '"entrypoint":"([^"]*)","cwd"') { $Matches[1] } else { $null }
      $sessions.Add([pscustomobject]@{
          agent    = 'claude'
          id       = $f.BaseName
          file     = $f.FullName
          cwd      = $cwd
          branch   = $branch
          start    = To-Ms $firstTs $(if ($IsWindows) { $f.CreationTime } else { $f.LastWriteTime })
          end      = To-Ms $lastTs $f.LastWriteTime
          title    = $title
          prompt   = $prompt
          prs      = @($prs)
          headless = [bool]($entry -like 'sdk*')
        })
    }
  }
}

Step 'claude'

# --- Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl; names in session_index.jsonl ---
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $userHome '.codex' }
$codexRoot = Join-Path $codexHome 'sessions'
if (Test-Path -LiteralPath $codexRoot) {
  $names = @{}
  $index = Join-Path $codexHome 'session_index.jsonl'
  if (Test-Path -LiteralPath $index) {
    foreach ($l in Get-Content -LiteralPath $index -Encoding utf8) {
      $i = Get-Str $l 'id'; $n = Get-Str $l 'thread_name'
      if ($i -and $n) { $names[$i] = $n }
    }
  }
  foreach ($f in Get-ChildItem -LiteralPath $codexRoot -Recurse -File -Filter 'rollout-*.jsonl') {
    if ($f.LastWriteTime -lt $startDt -or ($IsWindows -and $f.CreationTime -ge $endDt)) { continue }
    # The first line (session_meta) can be large (the base instructions): read a part of the file only.
    $headText = Read-Part $f.FullName 512KB -Head
    $nl = $headText.IndexOf("`n", $O)
    $meta = if ($nl -ge 0) { $headText.Substring(0, $nl) } else { $headText }
    $id = Get-Str $meta 'id'
    $metaTs = Get-Str $meta 'timestamp'
    if ($metaTs -and (To-Ms $metaTs $f.LastWriteTime) -ge $End) { continue }
    $source = if ($meta -match '"source":"(\w+)"') { $Matches[1] } elseif ($meta -match '"source":\{"subagent"') { 'subagent' } else { $null }
    $tailText = Read-Part $f.FullName 1MB
    # The last prompt of the person: Codex writes it as a user message with input_text (older
    # versions: an event user_message). The first user messages are AGENTS.md and <environment_context>.
    $prompt = Last-Codex-Prompt $tailText
    if (-not $prompt) { $prompt = Last-Codex-Prompt $headText }
    if (-not $prompt) { $m = $rxCodexOld.Match($headText); if ($m.Success) { $prompt = Decode $m.Groups[1].Value } }
    $i = $tailText.LastIndexOf('{"timestamp":"', $O)
    $lastTs = if ($i -ge 0 -and $tailText.Substring($i) -match '^\{"timestamp":"([^"]*)"') { $Matches[1] } else { $null }
    $sessions.Add([pscustomobject]@{
        agent    = 'codex'
        id       = $id
        file     = $f.FullName
        cwd      = Get-Str $meta 'cwd'
        branch   = $null
        start    = To-Ms $metaTs $(if ($IsWindows) { $f.CreationTime } else { $f.LastWriteTime })
        end      = To-Ms $lastTs $f.LastWriteTime
        title    = if ($id) { $names[$id] } else { $null }
        prompt   = $prompt
        prs      = @()
        headless = [bool]((Get-Str $meta 'originator') -eq 'codex_exec' -or $source -eq 'exec' -or $source -eq 'subagent')
      })
  }
}

Step 'codex'

# --- Git: the folders to check are the session folders and the given folders ---
$extra = @()
if ($Folders) {
  try { $extra = @(ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Folders)))) } catch {}
}
$folderList = @(@($extra) + @($sessions | ForEach-Object { $_.cwd }) | Where-Object { $_ } | Sort-Object -Unique)

# Stage 1: the checkout (top), the shared .git folder (common) and the checkout's own .git folder.
$resolved = @($folderList | ForEach-Object -ThrottleLimit 8 -Parallel {
    $f = $_
    if (-not (Test-Path -LiteralPath $f)) { return [pscustomobject]@{ folder = $f; top = $null; missing = $true } }
    $o = @(git -C $f rev-parse --path-format=absolute --show-toplevel --git-common-dir --absolute-git-dir 2>$null)
    if ($LASTEXITCODE -eq 0 -and $o.Count -ge 3) { [pscustomobject]@{ folder = $f; top = $o[0]; common = $o[1]; gitdir = $o[2] } }
    else { [pscustomobject]@{ folder = $f; top = $null } }
  })

Step 'resolve'

# Stage 2: 1 item for each repository (common), with each of its checkouts.
$since = ([DateTimeOffset]$startDt).ToString('yyyy-MM-ddTHH:mm:sszzz')
$until = ([DateTimeOffset]$endDt).ToString('yyyy-MM-ddTHH:mm:sszzz')
$groups = @($resolved | Where-Object { $_.top } | Group-Object common)
# The checkouts with a session of the day. Only a repository with a commit or a session of the day
# is in the day: a tool that changes a file in many repositories (a .gitignore) does not count.
$dayCwds = @($sessions | Where-Object { $_.start -lt $End -and $_.end -ge $Start } | ForEach-Object { $_.cwd })
$sessionTops = @($resolved | Where-Object { $_.top -and $dayCwds -contains $_.folder } | ForEach-Object { $_.top })
$repos = @($groups | ForEach-Object -ThrottleLimit 8 -Parallel {
    $start = $using:startDt; $sinceArg = "--since=$($using:since)"; $untilArg = "--until=$($using:until)"; $today = $using:Today; $withSession = $using:sessionTops
    $checkouts = @($_.Group | Sort-Object top -Unique)
    $common = $checkouts[0].common
    # The main folder of the repository: the folder of the shared .git (a bare repository: that folder).
    # Not the first checkout: a worktree can sort before it. Git runs in a checkout of the day.
    $main = if ((Split-Path -Leaf $common) -eq '.git') { Split-Path -Parent $common } else { $common }
    $main = $main -replace '\\', '/'
    $run = $checkouts[0].top
    # A commit, a checkout or a branch change writes a reflog: no reflog of the day means no commit of the day.
    $times = @()
    foreach ($p in @((Join-Path $common 'logs/HEAD')) + @($checkouts | ForEach-Object { Join-Path $_.gitdir 'logs/HEAD' })) {
      $i = Get-Item -LiteralPath $p -Force; if ($i) { $times += $i.LastWriteTime }
    }
    Get-ChildItem -LiteralPath (Join-Path $common 'logs/refs/heads') -Recurse -File -Force | ForEach-Object { $times += $_.LastWriteTime }
    $active = @($times | Where-Object { $_ -ge $start }).Count -gt 0
    $email = $null; $log = $null
    if ($active) {
      $email = (git -C $run config user.email 2>$null | Select-Object -First 1)
      if ($email) {
        $log = (git -c core.quotepath=false -C $run log --exclude=refs/stash --exclude=refs/remotes/*/HEAD --all --no-merges -F "--author=$email" $sinceArg $untilArg '--format=%x1e%h%x1f%ct%x1f%S%x1f%s' --shortstat 2>$null) -join "`n"
      }
    }
    $items = foreach ($c in $checkouts) {
      $dirty = $null
      $inDay = $active -or @($checkouts | Where-Object { $withSession -contains $_.top }).Count -gt 0
      if ($today -eq '1' -and $inDay) {
        $total = 0; $fresh = 0; $files = @()
        foreach ($l in @(git -c core.quotepath=false -C $c.top status --porcelain=v1 --untracked-files=normal 2>$null)) {
          if ($l.Length -lt 4) { continue }
          $total++
          $p = $l.Substring(3); if ($p -match ' -> ') { $p = ($p -split ' -> ')[-1] }
          $p = $p.Trim('"')
          $it = Get-Item -LiteralPath (Join-Path $c.top $p) -Force
          if ($it -and $it.LastWriteTime -ge $start) { $fresh++ }
          if ($files.Count -lt 30) { $files += $l }
        }
        $dirty = [pscustomobject]@{ total = $total; today = $fresh; files = @($files) }
      }
      [pscustomobject]@{ top = $c.top; branch = (git -C $c.top branch --show-current 2>$null | Select-Object -First 1); dirty = $dirty }
    }
    [pscustomobject]@{
      common    = $common
      main      = $main
      remote    = (git -C $run config --get remote.origin.url 2>$null | Select-Object -First 1)
      email     = $email
      active    = $active
      log       = $log
      checkouts = @($items)
    }
  })

Step 'git'

[pscustomobject]@{
  sessions = @($sessions)
  folders  = @($resolved | ForEach-Object { [pscustomobject]@{ folder = $_.folder; top = $_.top; missing = [bool]$_.missing } })
  repos    = $repos
} | ConvertTo-Json -Depth 8 -Compress
