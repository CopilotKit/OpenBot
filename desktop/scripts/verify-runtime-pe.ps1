#Requires -Version 7.0
# Checks every file under -Root carries a valid, timestamped Authenticode signature, as
# verify-windows-signatures.ps1 checks the Windows Desktop's own files: status Valid, the signer, a
# timestamp (without one, the signature stops validating when the certificate expires), and
# SignTool's Authenticode policy over every signature. The signer is either:
#   -Publisher NAME...: one of these signer names (the files the job has just signed, with the
#     Windows Desktop's own certificate); or
#   -Allowed FILE: the file, by its path under -Root, is listed in FILE (format 2 of
#     native-runtime-pe-publishers.json) with its exact SHA-256 and its signer certificate's
#     subject, issuer, serial number and SHA-256. A publisher's name alone lets no other file through.
#     Every file the list names must be under -Root: a listed file that arrives without its
#     signature (so among the files to sign instead) or not at all is refused, and so is an empty or
#     missing -Root.
#
# native-part-publish.yml, runtime-windows-sign, runs it on the Windows runtime's PE files: the ones
# the input already carries signed (-Allowed desktop/native-runtime-pe-publishers.json), and the ones
# it has just signed (-Publisher, the Windows Desktop's own publisher).
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [AllowEmptyCollection()][string[]]$Publisher,
    [string]$Allowed,
    [string]$SignToolPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($PSBoundParameters.ContainsKey('Publisher') -eq [bool]$Allowed) {
    throw 'Give exactly one of -Publisher and -Allowed.'
}
$listed = $null
if ($Allowed) {
    $list = Get-Content -Raw -LiteralPath $Allowed | ConvertFrom-Json -AsHashtable
    if ($list['format'] -ne 2 -or $list['files'] -isnot [hashtable]) {
        throw "$Allowed is not a format 2 list of signed files."
    }
    $listed = $list['files']
}

$files = @()
if (Test-Path -LiteralPath $Root -PathType Container) {
    $files = @(Get-ChildItem -LiteralPath $Root -Recurse -File)
}
if ($files.Count -eq 0) {
    if ($null -ne $listed) {
        throw "No PE files under $Root to check against $Allowed ($($listed.Count) listed): each listed file must arrive signed."
    }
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
if ($null -ne $listed) {
    $present = @{}
    foreach ($file in $files) {
        $present[[System.IO.Path]::GetRelativePath($Root, $file.FullName).Replace('\', '/')] = $true
    }
    foreach ($name in @($listed.Keys | Sort-Object)) {
        if (-not $present.ContainsKey($name)) {
            $problems += "${name}: listed in $Allowed but not among the signed files under $Root (missing, or it arrived without its signature)"
        }
    }
}
foreach ($file in $files) {
    $name = [System.IO.Path]::GetRelativePath($Root, $file.FullName).Replace('\', '/')
    $entry = $null
    if ($null -ne $listed) {
        $entry = $listed[$name]
        if ($null -eq $entry) {
            $problems += "${name}: not in $Allowed"
            continue
        }
        $sha256 = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($sha256 -cne $entry['sha256']) {
            $problems += "${name}: SHA-256 $sha256 is not the listed $($entry['sha256'])"
            continue
        }
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($signature.Status -ne 'Valid') {
        $problems += "${name}: the signature is $($signature.Status): $($signature.StatusMessage)"
        continue
    }
    $certificate = $signature.SignerCertificate
    if ($null -ne $entry) {
        $found = [ordered]@{
            subject = $certificate.Subject
            issuer = $certificate.Issuer
            serial = $certificate.SerialNumber.ToUpperInvariant()
            certificate_sha256 = $certificate.GetCertHashString(
                [System.Security.Cryptography.HashAlgorithmName]::SHA256).ToLowerInvariant()
        }
        foreach ($field in $found.Keys) {
            if ($found[$field] -cne $entry['signer'][$field]) {
                $problems += "${name}: signer $field '$($found[$field])' is not the listed '$($entry['signer'][$field])'"
            }
        }
    } else {
        $signer = $certificate.GetNameInfo(
            [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
        if ($Publisher -cnotcontains $signer) {
            $problems += "${name}: signed by '$signer', not one of: $($Publisher -join '; ')"
        }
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
$by = if ($null -ne $listed) { "the file and signer listed in $Allowed" } else { $Publisher -join '; ' }
if ($problems.Count -gt 0) {
    $problems | ForEach-Object { Write-Host "::error::$_" }
    throw "$($problems.Count) problems in $($files.Count) PE files under ${Root}: each must be Valid, timestamped, and signed by $by."
}
Write-Host "Checked $($files.Count) PE files under ${Root}: each Valid, timestamped, and signed by $by"
