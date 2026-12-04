param(
    [Parameter(Mandatory = $true)][string]$PlaywrightRoot,
    [Parameter(Mandatory = $true)][string]$ChromiumExe,
    [switch]$AuditOnly
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Join-Path $PSScriptRoot '../..')
# Sanitization is scoped to this pwsh process and its children.
Get-ChildItem Env: | Where-Object {
    $_.Name -in @('GH_TOKEN', 'GITHUB_TOKEN') -or $_.Name -like 'DARKTIDE_*'
} | ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }
$env:GH_CONFIG_DIR = Join-Path ([IO.Path]::GetTempPath()) ('glat-inv2-gh-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $env:GH_CONFIG_DIR | Out-Null
$env:SYP_W10_PLAYWRIGHT_ROOT = $PlaywrightRoot
$env:SYP_W10_CHROMIUM_EXE = $ChromiumExe
if (-not $AuditOnly) {
    foreach ($case in @(
        @{ Script = 'test:w11'; Log = 'w11-results.log' },
        @{ Script = 'test:w10:unit'; Log = 'w10-results.log' },
        @{ Script = 'test:w16:package'; Log = 'w16-results.log' }
    )) {
        & npm run $case.Script *> (Join-Path $PSScriptRoot $case.Log)
        if ($LASTEXITCODE -ne 0) { throw ('Failed: ' + $case.Script) }
    }
    & node --test tests/w11/review6.test.cjs *> (Join-Path $PSScriptRoot 'review6-results.log')
    if ($LASTEXITCODE -ne 0) { throw 'Failed: review6' }
}
& node tests/inv2/audit.cjs
if ($LASTEXITCODE -ne 0) { throw 'Failed: inv2 audit' }
& node tests/inv2/report.cjs
if ($LASTEXITCODE -ne 0) { throw 'Failed: inv2 report' }
