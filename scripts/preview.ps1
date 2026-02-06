$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptDir
$envPath = Join-Path $repoRoot ".env"

if (Test-Path $envPath) {
    Get-Content $envPath | ForEach-Object {
        $line = $_.Trim()
        if (-not $line -or $line.StartsWith("#")) {
            return
        }
        $pair = $line -split "=", 2
        if ($pair.Length -eq 2) {
            $name = $pair[0].Trim()
            $value = $pair[1].Trim()
            if ($name) {
                Set-Item -Path "Env:$name" -Value $value
            }
        }
    }
}

# Default bind target for LAN preview if not set in .env
if (-not $Env:KILO_BIND) {
    $Env:KILO_BIND = "0.0.0.0:5000"
}

# Default to allowing local control WS for dev if not set in .env
if (-not $Env:KILO_CONTROL_WHITELIST) {
    $Env:KILO_CONTROL_WHITELIST = "127.0.0.1,::1"
}

python (Join-Path $repoRoot "app.py")
