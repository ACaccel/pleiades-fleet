English | [繁體中文](../../../docs/zh-TW/tools/earthquake-alert/windows/README.md)

# 地牛Wake Up! earthquake alert relay (Windows)

When 地牛Wake Up! receives a strong-earthquake early warning that meets its
threshold, it runs `earthquake-alert.cmd`. The script sends the alert over
Tailscale HTTPS to nijika, which posts it to the channel each server chose in `/settings`.

```text
地牛Wake Up! → earthquake-alert.cmd → earthquake-alert.ps1
  → https://<server>.<tailnet>.ts.net/earthquake/alerts (tailnet only)
  → tailscale serve → nijika POST /alerts (127.0.0.1)
```

Server-side rules (setup steps are in the [runbook](../../../docs/ops/runbook.md#earthquake-alerts)):

- Every live alert is posted; the server's alert role is pinged only when the local intensity reaches the server's threshold (default 4).
- Updates for the same earthquake edit the original messages; the first update that reaches the threshold also sends a reply that pings the role.
- The app's test button sends fixed example values (see [Test](#test)), which count as a test: the request only reports success and posts nothing to Discord. Requests whose arrival time is more than 10 minutes old are treated the same way, which blocks replays.

## Requirements

- Windows 10 or 11 with the built-in Windows PowerShell 5.1.
- Tailscale on this computer, signed in to the same tailnet and connected.
- Two values from the server operator:
  - The alert URL, `https://<server>.<tailnet>.ts.net/earthquake/alerts`. The
    operator sees the full `/earthquake/` URL with `tailscale serve status`.
  - The key (`EARTHQUAKE_ALERT_KEY` on the server).

## Install

1. Put `earthquake-alert.cmd` and `earthquake-alert.ps1` in one fixed folder, such
   as `%LOCALAPPDATA%\Pleiades\earthquake-alert\`. Non-ASCII paths are fine. Do not
   re-save or convert `.ps1`; it must stay UTF-8 with BOM.
2. If the files were downloaded, unblock them in PowerShell:

   ```powershell
   Get-ChildItem "$env:LOCALAPPDATA\Pleiades\earthquake-alert" | Unblock-File
   ```

3. Create `earthquake-alert.config.json` beside the scripts (required) with the
   alert URL. The URL must be `https://`; without this file the script exits with
   code 1 (`setup-error`).

   ```json
   { "url": "https://<server>.<tailnet>.ts.net/earthquake/alerts" }
   ```

4. Create the key file and restrict it to the current user. Run this in a normal
   (non-administrator) PowerShell and paste the key when prompted:

   ```powershell
   $dir = Join-Path $env:LOCALAPPDATA 'Pleiades'
   New-Item -ItemType Directory -Force -Path $dir | Out-Null
   $keyFile = Join-Path $dir 'earthquake-alert.key'
   $secure = Read-Host -AsSecureString 'Paste the key'
   $plain = [Net.NetworkCredential]::new('', $secure).Password
   Set-Content -LiteralPath $keyFile -Value $plain -Encoding ASCII -NoNewline
   Remove-Variable plain, secure
   $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
   icacls $keyFile /inheritance:r /grant:r "*${sid}:F"
   icacls $keyFile
   ```

   The last command should list only your own account. Granting by SID avoids
   encoding problems with non-ASCII user names.

## 地牛Wake Up! settings

1. Check "run a program when an alert meets the warning intensity".
2. Choose `earthquake-alert.cmd` as the program (not `.ps1`).
3. Prefer unchecking "run only once". The Central Weather Administration issues
   updates for the same earthquake, and each update runs the script so the Discord
   messages follow.
4. Use the app's warning threshold to decide which alerts are sent. The server does
   not filter again and posts every alert it receives, but pings the role only from
   the server's threshold (`earthquake_alert.ping_min_local_intensity` in nijika's
   `config.json`, default 4). With the app at 3 and the server default, a level-3
   alert is posted without a ping.

## Test

Press "Test" in the app. It runs the program with these fixed example values and an
arrival time 20 seconds after the press (the timestamp below is only an example):

```text
--epicenter-lat=23.85 --epicenter-lon=120.82 --depth=10 --magnitude=7.3 --max-intensity=7 --local-intensity=5+ --arrival-time=1717142400 --remaining-time=20
```

The server treats it as a test and posts nothing. Success shows a "connection test
succeeded" box; failure shows an explanation. Only tests show a window; real alerts
do not, so they never block later alerts.

You can also run the same arguments in PowerShell and read the exit code:

```powershell
& "$env:LOCALAPPDATA\Pleiades\earthquake-alert\earthquake-alert.cmd" --epicenter-lat=23.85 --epicenter-lon=120.82 --depth=10 --magnitude=7.3 --max-intensity=7 --local-intensity=5+ --arrival-time=1717142400 --remaining-time=20
$LASTEXITCODE
```

## Log and exit codes

Each run appends a line to `%LOCALAPPDATA%\Pleiades\earthquake-alert.log`, such as
`result=created pinged=True guilds=2 status=200 attempts=1 local=5+ ...`. The log
never contains the key.

| Exit code | Meaning                                                         |
| --------- | --------------------------------------------------------------- |
| `0`       | Posted (`created`), updated (`updated`) or test passed (`test`) |
| `1`       | Bad arguments, or a config or key file problem (`setup-error`)  |
| `2`       | Request failed (`failed`); the log has the HTTP status and why  |

On a connection failure or a 5xx response the script retries once at once; each
request waits at most 5 seconds.

## Troubleshooting

| Symptom                                         | Action                                                                                                                                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `status=401`, "key mismatch"                    | The key file differs from the server. Confirm the key with the operator and redo install step 4.                                                                                           |
| `status=0`, timeout, "cannot reach server"      | Check Tailscale is connected (`tailscale status`). Opening the URL in a browser and seeing `{"error":"unauthorized"}` means the network and nijika work.                                   |
| `status=404` or another unexpected status       | Check the URL ends with `/earthquake/alerts`; if it does, the server's `tailscale serve` path or nijika's alert settings may be off. Ask the operator.                                     |
| `status=503`                                    | nijika just started and Discord is not ready yet; test again shortly.                                                                                                                      |
| `setup-error`                                   | The log says why: `config file ...` means `earthquake-alert.config.json` is missing, malformed or not `https://` (step 3); `key file ...` means the key file is missing or empty (step 4). |
| "running scripts is disabled" when run manually | The `.cmd` already uses `-ExecutionPolicy Bypass`; if it is still blocked, a group policy may enforce it. Check `Get-ExecutionPolicy -List` and install step 2.                            |
| No log at all                                   | The app did not run the program. Check the app's checkbox and program path, and test with the manual command above.                                                                        |
