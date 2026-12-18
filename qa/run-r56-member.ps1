# Local-only QA. No credentials, package downloads, or persistent configuration.
[CmdletBinding()]
param(
    [ValidateSet('serve', 'latency', 'parallel', 'smoke', 'auth-only', 'isolation', 'examples', 'selection', 'hour', 'session', 'idle', 'modules', 'engine', 'all')]
    [string] $Mode = 'parallel',
    [string] $QaHome = (Join-Path $env:USERPROFILE '.local/share/FactAIWrite/r56-member-qa')
)

$ErrorActionPreference = 'Stop'
$values = @{}
function Set-QAEnvironment([string] $Key, [string] $Value) {
    if (-not $values.ContainsKey($Key)) {
        $values[$Key] = [Environment]::GetEnvironmentVariable($Key, 'Process')
    }
    [Environment]::SetEnvironmentVariable($Key, $Value, 'Process')
}

function Find-QAFile([string] $Name, [string[]] $Candidates) {
    foreach ($candidate in $Candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    throw "Missing $Name. See qa/r56-member-README.md."
}

$root = Split-Path -Parent $PSScriptRoot
$python = Find-QAFile 'Python 3.12' @(
    $env:R56_PYTHON
    (Join-Path $env:USERPROFILE '.local/share/FactAIWrite/r56-venv/Scripts/python.exe')
    (Join-Path $QaHome 'venv/Scripts/python.exe')
    (Join-Path $root '.venv/Scripts/python.exe')
)
$node = Find-QAFile 'Node.js' @(
    $env:R56_NODE
    (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    (Join-Path $env:ProgramFiles 'nodejs/node.exe')
)
$zip = Find-QAFile 'HWT_FULL_v5_r56.zip' @(
    $env:R56_ZIP
    (Join-Path $env:USERPROFILE 'Downloads/HWT_FULL_v5_r56.zip')
)
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne 'B777B3BE6EE6D70EA10B856355CB2CE0526F1B4EF81969D88B957191F5867D4E') {
    throw 'The R56 ZIP digest does not match the supplied release.'
}

Push-Location -LiteralPath $root
try {
    Set-QAEnvironment 'R56_PYTHON' $python
    Set-QAEnvironment 'R56_NODE' $node
    Set-QAEnvironment 'R56_ZIP' $zip
    Set-QAEnvironment 'R56_PLATFORM_QA' ''
    Set-QAEnvironment 'NODE_OPTIONS' ''
    if ($Mode -in 'modules', 'all') {
        & $node --test --test-concurrency=1 qa/r56-member.test.mjs qa/r56-usage.test.mjs qa/r56-service.test.mjs qa/r56-pool.test.mjs
        if ($LASTEXITCODE -ne 0) { throw 'Member gateway regression failed.' }
    }
    if ($Mode -notin 'modules', 'engine') {
        $adminModules = Join-Path (Split-Path -Parent $QaHome) 'r56-member-admin/node_modules'
        Set-QAEnvironment 'NODE_PATH' ($adminModules + ';' + (Join-Path $QaHome 'node_modules'))
        Set-QAEnvironment 'JAVA' (Find-QAFile 'Java 25' @(
            $env:JAVA
            (Join-Path $QaHome 'java25/jdk4py/java-runtime/bin/java.exe')
            (Get-Command java.exe -ErrorAction SilentlyContinue).Source
        ))
        Set-QAEnvironment 'R56_FIRESTORE_JAR' (Find-QAFile 'Firestore emulator' @(
            $env:R56_FIRESTORE_JAR
            (Join-Path $QaHome 'cloud-firestore-emulator-v1.23.0.jar')
        ))
        Set-QAEnvironment 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH' (Find-QAFile 'Chrome' @(
            $env:PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
            (Join-Path $env:ProgramFiles 'Google/Chrome/Application/chrome.exe')
        ))
        $suites = if ($Mode -eq 'all') { 'parallel', 'selection', 'isolation', 'examples' } else { $Mode }
        foreach ($suite in $suites) {
            $flags = @()
            if ($suite -ne 'smoke') { $flags += "--$suite" }
            & $node qa/r56-member-smoke.mjs @flags
            if ($LASTEXITCODE -ne 0) { throw "Member QA failed ($suite)." }
        }
    }
    if ($Mode -in 'engine', 'all') {
        Set-QAEnvironment 'R56_PLATFORM_QA' '1'
        Set-QAEnvironment 'NODE_OPTIONS' '--import=./scripts/r56-platform.mjs'
        & $node --test --test-concurrency=1 qa/r56-parallel.test.mjs qa/r56-proofreading.test.mjs
        if ($LASTEXITCODE -ne 0) { throw 'R56 regression failed.' }
    }
}
finally {
    foreach ($key in $values.Keys) {
        [Environment]::SetEnvironmentVariable($key, $values[$key], 'Process')
    }
    Pop-Location
}
