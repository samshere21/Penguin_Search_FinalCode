$ErrorActionPreference = 'Stop'
$secret = $null
$resultCode = 1
try {
    $secret = Read-Host 'Local PostgreSQL postgres password for report moderation' -AsSecureString
    if ($secret.Length -eq 0) { throw 'Enter the local PostgreSQL postgres password.' }
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $password = [System.Net.NetworkCredential]::new('', $secret).Password
    ConvertTo-Json -InputObject $password -Compress | & node (Join-Path $PSScriptRoot 'installReportModeration.js')
    $resultCode = $LASTEXITCODE
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
} finally {
    if ($null -ne $secret) { $secret.Dispose() }
}
exit $resultCode
