#Requires -Version 7.0
# Checks every file under -Root carries a valid, timestamped Authenticode signature from one of
# -Publisher, as verify-windows-signatures.ps1 checks the Windows Desktop's own files: status Valid,
# the signer's name, a timestamp (without one, the signature stops validating when the certificate
# expires), and SignTool's Authenticode policy over every signature.
#
# native-part-publish.yml, runtime-windows-sign, runs it on the Windows runtime's PE files: the ones
# the input already carries signed (publishers committed in native-runtime-pe-publishers.json), and
# the ones it has just signed (the Windows Desktop's own publisher).
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$Publisher,
    [string]$SignToolPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$files = @()
if (Test-Path -LiteralPath $Root -PathType Container) {
    $files = @(Get-ChildItem -LiteralPath $Root -Recurse -File)
}
if ($files.Count -eq 0) {
    Write-Host "No PE files under $Root to check"
    exit 0
}
if (-not $SignToolPath) {
    $command = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($command) {
        $SignToolPath = $command.Source
    } else {
        $sdkTools = @(Get-ChildItem -Path "${env:ProgramFiles(x86)}/Windows Kits/10/bin/*/x64/signtool.exe" -File |
            Sort-Object FullName -Descending)
        if ($sdkTools.Count -eq 0) {
            throw 'Windows SDK signtool.exe was not found.'
        }
        $SignToolPath = $sdkTools[0].FullName
    }
}

$problems = @()
foreach ($file in $files) {
    $name = [System.IO.Path]::GetRelativePath($Root, $file.FullName)
    $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($signature.Status -ne 'Valid') {
        $problems += "${name}: the signature is $($signature.Status): $($signature.StatusMessage)"
        continue
    }
    $signer = $signature.SignerCertificate.GetNameInfo(
        [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if ($Publisher -cnotcontains $signer) {
        $problems += "${name}: signed by '$signer', not one of: $($Publisher -join '; ')"
    }
    if ($null -eq $signature.TimeStamperCertificate) {
        $problems += "${name}: the signature has no timestamp"
    }
    # /pa applies Authenticode policy; /all checks every signature; /tw fails on a missing timestamp.
    $verification = & $SignToolPath verify /pa /all /tw $file.FullName 2>&1
    if ($LASTEXITCODE -ne 0) {
        $problems += "${name}: SignTool verification failed (exit $LASTEXITCODE): $($verification -join ' ')"
    }
}
if ($problems.Count -gt 0) {
    $problems | ForEach-Object { Write-Host "::error::$_" }
    throw "$($problems.Count) of $($files.Count) PE files under $Root are not validly signed by a listed publisher."
}
Write-Host "Checked $($files.Count) PE files under ${Root}: each Valid, timestamped, and signed by $($Publisher -join '; ')"
