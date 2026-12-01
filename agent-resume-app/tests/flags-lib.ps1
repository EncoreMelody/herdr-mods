# Loads only the parsing functions and tables of the hook (ASCII, works in 5.1 and 7).
param([string]$Hook, [string]$In)
$ast = [System.Management.Automation.Language.Parser]::ParseFile($Hook, [ref]$null, [ref]$null)
foreach ($fn in $ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -match 'Split-CommandLine|Get-AgentArguments|Get-ResumeArgs' }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$a = $ast.Find({ param($x) $x -is [System.Management.Automation.Language.AssignmentStatementAst] -and $x.Left.Extent.Text -eq '$Agents' }, $true)
. ([scriptblock]::Create($a.Extent.Text))
Add-Type -Namespace W -Name Api -MemberDefinition '[DllImport("shell32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern System.IntPtr CommandLineToArgvW(string s, out int n);'
function Api([string]$s) {
    $n = 0; $p = [W.Api]::CommandLineToArgvW($s, [ref]$n)
    $out = for ($i = 0; $i -lt $n; $i++) { [Runtime.InteropServices.Marshal]::PtrToStringUni([Runtime.InteropServices.Marshal]::ReadIntPtr($p, $i * [IntPtr]::Size)) }
    return , @($out)
}
$reader = [IO.File]::ReadAllText($In, [Text.Encoding]::UTF8) | ConvertFrom-Json
$res = foreach ($q in $reader) {
    if ($q.split) { $m = Split-CommandLine $q.split; $w = Api $q.split; [pscustomobject]@{ mine = $m; api = $w } }
    else {
        $Agent = $q.agent; $def = $Agents[$Agent]
        $r = Get-ResumeArgs (Get-AgentArguments $q.line)
        if ($r -is [string]) { [pscustomobject]@{ args = $r; hold = '' } } else { [pscustomobject]@{ args = "$($r.args)"; hold = "$($r.hold)" } }
    }
}
[IO.File]::WriteAllText("$In.out", (ConvertTo-Json @($res) -Depth 5 -Compress), (New-Object Text.UTF8Encoding $false))
