# Axor: set up this Windows computer for a Control Plane, once.
#
#   & ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) <plane-url> <key>
#
# In PowerShell (Windows PowerShell 5.1 or PowerShell 7), not WSL. Installs uv
# if it is missing, then axor-wrap, then runs
# `axor-wrap connect <plane-url> --key <key>`: the agents' hooks and the
# background service (a Task Scheduler task at your logon). The key comes from
# the plane's Connect page; an open plane needs none. It is never printed.
#
# Run as a script block, not a file, so no execution policy is in the way; it
# never calls exit, which would close the window it was pasted into.
param([string]$Url, [string]$Key)

function Say([string]$Text) { Write-Host "axor: $Text" }
function Fail([string]$Text) { Write-Host "axor: $Text" -ForegroundColor Red }

if (-not $Url) {
  Fail 'usage: & ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) <plane-url> <key>'
  return
}

# Windows PowerShell 5.1 may still offer TLS 1.0 first
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
  Say 'installing uv (https://astral.sh/uv)'
  # in a PowerShell of its own: its installer may exit, and must not close this one
  $shell = (Get-Process -Id $PID).Path
  & $shell -NoProfile -ExecutionPolicy ByPass -Command 'irm https://astral.sh/uv/install.ps1 | iex'
  $env:Path = "$env:USERPROFILE\.local\bin;$env:USERPROFILE\.cargo\bin;$env:Path"
  if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Fail 'uv was installed but is not on PATH: open a new PowerShell and run this again'
    return
  }
}

Say 'installing axor-wrap'
& uv tool install --upgrade 'axor-wrap[plane]'
if ($LASTEXITCODE -ne 0) {
  Fail 'axor-wrap did not install (see above)'
  return
}
$bin = (& uv tool dir --bin | Select-Object -First 1)
if ($bin) { $env:Path = "$bin;$env:Path" }

if ($Key) {
  & axor-wrap connect $Url --key $Key
} else {
  & axor-wrap connect $Url
}
if ($LASTEXITCODE -ne 0) {
  Fail 'axor-wrap connect did not finish (see above)'
}
