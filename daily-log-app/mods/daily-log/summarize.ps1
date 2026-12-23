# daily-log summary: sends a prompt file to a headless agent on its standard input and prints the reply.
#
# The prompt goes through a file and stdin, not through the command line: the data of a day can be
# larger than the 32,767 characters of a Windows command line.
param(
  [string]$Agent = "claude",  # "claude" or "codex"
  [string]$Model = "",        # empty: the default model of the agent
  [string]$PromptFile         # a UTF-8 file with the whole prompt
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$prompt = [IO.File]::ReadAllText($PromptFile, [Text.Encoding]::UTF8)
if ($Agent -eq 'codex') {
  # "-" reads the prompt from stdin. read-only: the agent cannot change files.
  $argv = @('exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only')
  if ($Model) { $argv += @('-m', $Model) }
  $prompt | & codex @argv '-'
} else {
  # --no-session-persistence: the call is not a session in the history (and not in the next Daily Log).
  # --tools "": the model only writes text.
  # --system-prompt: a short writer prompt instead of the prompt of the coding agent.
  $system = 'You write short stand-up notes from data that you get. You never use tools and never explain your process. You reply only with the <notes> block that the user asks for.'
  $argv = @('-p', '--no-session-persistence', '--tools', '', '--system-prompt', $system)
  if ($Model) { $argv += @('--model', $Model) }
  $prompt | & claude @argv
}
exit $LASTEXITCODE
