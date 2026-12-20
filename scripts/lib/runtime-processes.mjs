import { linuxMemory } from './performance-budget.mts';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

function powershell(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 10_000,
  });
}

let ticks;
function linuxProcesses() {
  ticks ??= Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }));
  if (!(ticks > 0)) throw new Error('INVALID_CLOCK_TICKS');
  const rows = [];
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue;
    try {
      const stat = fs.readFileSync('/proc/' + entry + '/stat', 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (fields[0] === 'Z') continue;
      rows.push({
        pid: Number(entry),
        ppid: Number(fields[1]),
        cpu: (1000 * (Number(fields[11]) + Number(fields[12]))) / ticks,
      });
    } catch (error) {
      if (!['ENOENT', 'ESRCH', 'EACCES'].includes(error.code)) throw error;
    }
  }
  return rows;
}

function processTree(root, platform) {
  const rows =
    platform === 'linux'
      ? linuxProcesses()
      : JSON.parse(
          powershell(`
    Get-CimInstance Win32_Process | ForEach-Object {
      @{pid=$_.ProcessId;ppid=$_.ParentProcessId;cpu=($_.UserModeTime+$_.KernelModeTime)/10000;bytes=$_.WorkingSetSize}
    } | ConvertTo-Json -Compress
  `),
        );
  const ids = new Set([root]);
  for (const pid of ids) for (const row of rows) if (row.ppid === pid) ids.add(row.pid);
  const tree = rows.filter((row) => ids.has(row.pid));
  if (!tree.some((row) => row.pid === root)) throw new Error('PRODUCTION_PROCESS_MISSING');
  return tree;
}

export function readRuntimePids(root, platform) {
  return processTree(root, platform).map((row) => row.pid);
}

export function readRuntimeProcesses(root, platform) {
  const cpu = new Map();
  let rssMiB = 0;
  let pssMiB = 0;
  for (const row of processTree(root, platform)) {
    if (platform === 'linux') {
      try {
        const usage = linuxMemory(fs.readFileSync('/proc/' + row.pid + '/smaps_rollup', 'utf8'));
        rssMiB += usage.rssMiB;
        pssMiB += usage.pssMiB;
      } catch (error) {
        if (['ENOENT', 'ESRCH'].includes(error.code)) continue;
        throw error;
      }
    } else rssMiB += Number(row.bytes) / 1048576;
    cpu.set(row.pid, row.cpu);
  }
  if (!cpu.has(root) || !(rssMiB > 0)) throw new Error('PRODUCTION_METRICS_UNAVAILABLE');
  return {
    cpu,
    rssMiB,
    pssMiB: platform === 'linux' ? pssMiB : undefined,
    time: performance.now(),
  };
}

export function runtimeCpu(previous, current) {
  let delta = 0;
  for (const [pid, time] of current.cpu) delta += Math.max(0, time - (previous.cpu.get(pid) ?? 0));
  return (100 * delta) / (current.time - previous.time);
}

export function requestGracefulQuit(child, platform) {
  if (platform === 'linux') {
    if (!child.kill('SIGTERM')) throw new Error('PRODUCTION_SMOKE_SIGNAL_FAILED');
    return;
  }
  // Invoke Electron's native File > Exit on the owned window only.
  if (!Number.isSafeInteger(child.pid) || child.pid <= 0) throw new Error('INVALID_CHILD_PID');
  powershell(`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName UIAutomationClient
    $window=[System.Windows.Automation.AutomationElement]::FromHandle((Get-Process -Id ${child.pid}).MainWindowHandle)
    $menu=[System.Windows.Automation.ControlType]::MenuItem
    $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,$menu)
    $scope=[System.Windows.Automation.TreeScope]::Descendants
    $items=$window.FindAll($scope,$condition)
    $file=$items | Where-Object { $_.Current.Name -in 'File','Dosya' } | Select-Object -First 1
    $file.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
    $exit=$window.FindAll($scope,$condition) | Where-Object { $_.Current.Name -in 'Exit','Quit','Çıkış' } | Select-Object -First 1
    $exit.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  `);
}
