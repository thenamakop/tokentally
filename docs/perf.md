# Performance Report

Windows 11 (`Microsoft Windows NT 10.0.26300.0`), Intel Core i9-14900HX with 32 logical processors, Node v26.13.0. `tally statusline` latency was measured on 2026-12-21; installer sizes and idle states B and C come from the build of 2026-12-22 17:42 (version still 1.0.0), which creates the popover and pill windows only when they're needed. State A comes from an earlier build of that change, made at 15:28 the same day.

| Metric | Measured | Target | Met |
| --- | --- | --- | --- |
| `tally statusline` p95 (3 runs of 50) | 63.4 / 62.7 / 62.2 ms | < 150 ms | Yes |
| MSI installer | 2,867,200 bytes | < 15 MB | Yes |
| NSIS installer | 2,136,364 bytes | < 15 MB | Yes |
| A. Idle working set, fresh start, pill off, popover never opened | 25 / 25 MB | < 100 MB | Yes |
| B. Idle working set, pill off, popover closed for 60 s | 42.3 MB | < 100 MB | Yes |
| C. Idle working set, pill on, popover closed for 60 s | 442 MB | < 100 MB | **No** |
| Idle private memory, A | 12.8 / 12.8 MB | — | — |
| Idle private memory, B | 17.2 MB | — | — |
| Idle private memory, C | 188.4 MB | — | — |
| Idle CPU, A, B and C (30 s average) | 0 % each | — | — |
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

Read on 2026-12-22 from the two files under `apps\widget\src-tauri\target\release\bundle\` and from `target\release\tokentally-widget.exe`, all written at 17:42 by `pnpm --filter widget tauri build`.

```
Name                            Length
TokenTally_1.0.0_x64_en-US.msi 2867200
TokenTally_1.0.0_x64-setup.exe 2136364
tokentally-widget.exe          6739456
```

## Idle memory and CPU

Measured on 2026-12-22 on installed (NSIS) builds, running on live data with a Claude Code session open. In each state the widget sat idle for 60 s before the script below ran. State A was measured twice on the 15:28 build. States C and B were measured once each on the 17:42 build, in that order and in one run of the app, with the popover and pill used beforehand. The script sums only TokenTally's own process tree: the widget and its `msedgewebview2.exe` descendants. WebView2 processes belonging to other apps are left out.

The popover is destroyed 30 s after it closes and the pill as soon as it's turned off. With neither open, no WebView2 process is left. The pill needs WebView2, so state C is still over the 100 MB target.

The working-set total counts pages that WebView2 processes share once per process. Private memory doesn't, which makes it the tighter figure.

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

A. Fresh start, pill off, popover never opened (15:28 build). Both runs gave the same figures:

```
ProcessName          Id WS_MB Private_MB
tokentally-widget 29900 25.00      12.80
Processes in tree: 1
Total working set MB: 25
Total private MB: 12.8
Average CPU % over 30 s: 0
```

B. Pill off, popover opened and then closed for 60 s (17:42 build):

```
ProcessName          Id WS_MB Private_MB
tokentally-widget 46200 42.30      17.20
Processes in tree: 1
Total working set MB: 42.3
Total private MB: 17.2
Average CPU % over 30 s: 0
```

C. Pill on, popover closed for 60 s (17:42 build):

```
ProcessName          Id  WS_MB Private_MB
msedgewebview2     7976  69.70      27.90
msedgewebview2    11460  23.70       7.30
msedgewebview2    22060  17.00       3.10
msedgewebview2    29448 109.10      86.00
msedgewebview2    32092 135.30      35.20
msedgewebview2    32752  45.10      11.10
tokentally-widget 46200  42.20      17.70
Processes in tree: 7
Total working set MB: 442
Total private MB: 188.4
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

- 2026-12-22 15:28 build, the first with windows created on demand: state B 44 / 44 MB working set and 18.3 / 18.3 MB private; state C 426.1 / 426.3 MB working set and 172.5 / 172.6 MB private; CPU 0 / 0 % each.
- 2026-12-22 11:01 build (1.0.0), which kept both windows loaded all the time: `TokenTally_1.0.0_x64_en-US.msi` 2,846,720 bytes, `TokenTally_1.0.0_x64-setup.exe` 2,127,689 bytes, `tokentally-widget.exe` 6,722,048 bytes; 8 processes, idle working set 521.7 / 526 MB, private memory 217.2 / 222.4 MB, CPU 0 / 0 %. Measured with the same script after 60 s idle, popover closed and pill hidden.
- 2026-12-21 build, before the redesign: `TokenTally_1.0.0_x64_en-US.msi` 2,412,544 bytes, `TokenTally_1.0.0_x64-setup.exe` 1,712,851 bytes, `tokentally-widget.exe` 6,300,672 bytes.
- 2026-12-20 build, earlier identifier: `TokenTally_1.0.0_x64_en-US.msi` 2,408,448 bytes, `TokenTally_1.0.0_x64-setup.exe` 1,709,318 bytes.
- Earlier `tally statusline` run (50 runs, Node v24.21.0, method not recorded in the repo): min 125.7, p50 136.2, p95 151.3, max 159.6 ms.
