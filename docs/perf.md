# Performance Report

Windows 11 (`Microsoft Windows NT 10.0.26300.0`), Intel Core i9-14900HX with 32 logical processors, Node v26.13.0. `tally statusline` latency was measured on 2026-12-21; installer sizes, idle memory and idle CPU come from the 1.0.0 build measured on 2026-12-22.

| Metric | Measured | Target | Met |
| --- | --- | --- | --- |
| `tally statusline` p95 (3 runs of 50) | 63.4 / 62.7 / 62.2 ms | < 150 ms | Yes |
| MSI installer | 2,846,720 bytes | < 15 MB | Yes |
| NSIS installer | 2,127,689 bytes | < 15 MB | Yes |
| Idle working set, widget process tree | 521.7 / 526 MB | < 100 MB | **No** |
| Idle private memory, widget process tree | 217.2 / 222.4 MB | — | — |
| Idle CPU, widget process tree (30 s average) | 0 / 0 % | — | — |
| File-watch update latency | Not measured | — | — |

## `tally statusline` latency

Each run starts a new Node process, so the numbers include Node's cold start.

```bash
pnpm build
node scripts/bench-statusline.mjs
```

[`scripts/bench-statusline.mjs`](../scripts/bench-statusline.mjs) runs `node packages/cli/dist/index.js statusline --fixture fixtures/statusline-subscription.json --now 1738418400 --no-write` 50 times. It uses a temporary `TOKENTALLY_DATA_DIR`, times each process from spawn to exit, and reports nearest-rank percentiles.

```
node v26.13.0, win32 10.0.26300, runs 50
min 49.3 ms  p50 53.7 ms  p95 63.4 ms  max 68.0 ms

node v26.13.0, win32 10.0.26300, runs 50
min 49.2 ms  p50 53.0 ms  p95 62.7 ms  max 67.0 ms

node v26.13.0, win32 10.0.26300, runs 50
min 49.7 ms  p50 53.0 ms  p95 62.2 ms  max 63.1 ms
```

## Installer sizes

Read on 2026-12-22 from the two files under `apps\widget\src-tauri\target\release\bundle\` and from `target\release\tokentally-widget.exe`, all written at 11:01 by `pnpm --filter widget tauri build`.

```
Name                            Length
TokenTally_1.0.0_x64_en-US.msi 2846720
TokenTally_1.0.0_x64-setup.exe 2127689
tokentally-widget.exe          6722048
```

## Idle memory and CPU

Measured on 2026-12-22 on the installed (NSIS) 1.0.0 build, running on live data: a current `live.json` and existing Claude Code transcripts, with a Claude Code session open. The popover was closed and the pill hidden. The 2026-12-21 figures came from an empty-state run of an earlier build, so the two aren't directly comparable. After 60 s idle, the script below ran twice. It sums only TokenTally's own process tree: the widget and its `msedgewebview2.exe` descendants. WebView2 processes belonging to other apps are left out.

The working-set total counts pages that WebView2 processes share once per process. Private memory doesn't, which makes it the tighter figure. Both are over the 100 MB target, and most of the memory belongs to the WebView2 children rather than the widget process.

```powershell
$root = (Get-Process tokentally-widget -ErrorAction Stop | Select-Object -First 1).Id
$all  = Get-CimInstance Win32_Process
$ids  = [System.Collections.Generic.List[int]]::new(); $ids.Add($root)
do {
  $added = $false
  foreach ($p in $all) {
    if ($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId)) { $ids.Add([int]$p.ProcessId); $added = $true }
  }
} while ($added)
$s1 = Get-Process -Id $ids -ErrorAction SilentlyContinue; $c1 = ($s1 | Measure-Object CPU -Sum).Sum
Start-Sleep -Seconds 30
$s2 = Get-Process -Id $ids -ErrorAction SilentlyContinue; $c2 = ($s2 | Measure-Object CPU -Sum).Sum
$s2 | Select-Object ProcessName, Id, @{N='WS_MB';E={[math]::Round($_.WorkingSet64/1MB,1)}}, @{N='Private_MB';E={[math]::Round($_.PrivateMemorySize64/1MB,1)}}
"Processes in tree: $($ids.Count)"
"Total working set MB: " + [math]::Round((($s2 | Measure-Object WorkingSet64 -Sum).Sum)/1MB,1)
"Total private MB: " + [math]::Round((($s2 | Measure-Object PrivateMemorySize64 -Sum).Sum)/1MB,1)
"Average CPU % over 30 s: " + [math]::Round((($c2 - $c1) / 30) / [Environment]::ProcessorCount * 100, 2)
```

Run 1:

```
ProcessName          Id WS_MB Private_MB
msedgewebview2    21816  93.2       74.5
msedgewebview2    30008  16.1        3.1
msedgewebview2    37328  41.8       10.9
msedgewebview2    40060  23.1        7.2
msedgewebview2    41060  73.9       29.8
msedgewebview2    44060    93       38.5
msedgewebview2    45944 134.3       35.4
tokentally-widget 42324  46.3       17.8
Processes in tree: 8
Total working set MB: 521.7
Total private MB: 217.2
Average CPU % over 30 s: 0
```

Run 2:

```
ProcessName          Id WS_MB Private_MB
msedgewebview2    21816    99       80.7
msedgewebview2    30008  16.1        3.1
msedgewebview2    37328  41.8       10.9
msedgewebview2    40060  23.1        7.2
msedgewebview2    41060  73.6       29.8
msedgewebview2    44060  91.8       37.5
msedgewebview2    45944 134.3       35.5
tokentally-widget 42324  46.3       17.8
Processes in tree: 8
Total working set MB: 526
Total private MB: 222.4
Average CPU % over 30 s: 0
```

## File-watch update latency

Not measured. The widget doesn't log file-watch events with timestamps, so there was nothing to time against.

## Release constants

| Constant | Value |
| --- | --- |
| Bundle identifier | `io.github.thenamakop.tokentally` (changed on 2026-12-21) |
| MSI upgrade code (`bundle.windows.wix.upgradeCode`) | `5457160f-eb8f-5ecd-8078-1801bf7247ed` |

The upgrade code is pinned to the value Tauri derived from the product name before the identifier changed (`tauri inspect wix-upgrade-code`). MSI installs made under the earlier identifier therefore upgrade in place.

What depends on the identifier, and what changes for an existing install:

- **WebView2 data folder**, `%LOCALAPPDATA%\<identifier>`: new installs use `%LOCALAPPDATA%\io.github.thenamakop.tokentally`. The folder named after the earlier identifier is left behind in `%LOCALAPPDATA%` and can be deleted. It holds only WebView cache, because the widget's settings and data live in `%USERPROFILE%\.tokentally`.
- **Single-instance lock**, a mutex named `<identifier>-sim`: an old build and a new build don't see each other's lock. Quit the old widget before starting the new one.
- **Autostart entry:** unchanged. It's keyed on the product name (`TokenTally`), not the identifier.
- **App data**, `%USERPROFILE%\.tokentally`: unchanged.

## History

- 2026-12-21 build, before the redesign: `TokenTally_1.0.0_x64_en-US.msi` 2,412,544 bytes, `TokenTally_1.0.0_x64-setup.exe` 1,712,851 bytes, `tokentally-widget.exe` 6,300,672 bytes.
- 2026-12-20 build, earlier identifier: `TokenTally_1.0.0_x64_en-US.msi` 2,408,448 bytes, `TokenTally_1.0.0_x64-setup.exe` 1,709,318 bytes.
- Earlier `tally statusline` run (50 runs, Node v24.21.0, method not recorded in the repo): min 125.7, p50 136.2, p95 151.3, max 159.6 ms.
