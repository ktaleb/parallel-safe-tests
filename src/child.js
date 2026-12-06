// Running the test command: inherited stdio, signals forwarded, exit code
// passed through. Plus the watchdog that stops the command if pst itself is
// killed with SIGKILL (which no handler can catch).

import { spawn, execFileSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

/** Quote one argument for cmd.exe. */
export function quoteWin(arg) {
  if (arg === '') return '""';
  return /[\s"&|<>^%(),;!]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

export function spawnCommand(argv, env) {
  if (process.platform === 'win32') {
    // .cmd shims (npm, npx, vitest) need the shell on Windows.
    return spawn(argv.map(quoteWin).join(' '), { stdio: 'inherit', env, shell: true, windowsHide: false });
  }
  return spawn(argv[0], argv.slice(1), { stdio: 'inherit', env });
}

/** Exit code for a child that ended: its code, or 128 + signal number. */
export function exitCodeOf(code, signal) {
  if (code !== null && code !== undefined) return code;
  return 128 + (os.constants.signals[signal] ?? 1);
}

/**
 * Forward SIGTERM and SIGHUP to the child. SIGINT is forwarded only when it
 * did not come from a terminal: a Ctrl+C at a terminal already reached the
 * child (same foreground process group), and on Windows the console delivers
 * it to every process attached to it. pst itself never dies on SIGINT while
 * the child runs, so its locks are held until the child exits.
 */
export function forwardSignals(child) {
  const handlers = {};
  const fwd = (sig) => () => { if (child.exitCode === null && child.signalCode === null) { try { child.kill(sig); } catch {} } };
  handlers.SIGTERM = fwd('SIGTERM');
  handlers.SIGHUP = fwd('SIGHUP');
  handlers.SIGINT = process.platform === 'win32' || process.stdin.isTTY ? () => {} : fwd('SIGINT');
  for (const [s, h] of Object.entries(handlers)) {
    try { process.on(s, h); } catch {}
  }
  return () => { for (const [s, h] of Object.entries(handlers)) process.removeListener(s, h); };
}

export function waitForExit(child) {
  return new Promise((resolve) => {
    child.on('error', (err) => resolve({ code: 127, signal: null, error: err }));
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
}

/** Start the watchdog: it kills the child's tree if `parentPid` disappears. */
export function startWatchdog(parentPid, childPid) {
  const script = fileURLToPath(new URL('./watchdog.js', import.meta.url));
  // cwd outside the checkout: a watchdog must never hold a worktree's folder open.
  const wd = spawn(process.execPath, [script, String(parentPid), String(childPid)], { cwd: os.tmpdir(), detached: true, stdio: 'ignore', windowsHide: true });
  wd.unref();
  return wd;
}

/** The pid and every descendant of it (POSIX: ps; Windows: taskkill /T does it). */
export function descendants(pid) {
  const out = execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8' });
  const kids = new Map();
  for (const line of out.split('\n')) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (!p) continue;
    if (!kids.has(pp)) kids.set(pp, []);
    kids.get(pp).push(p);
  }
  const all = [];
  const stack = [pid];
  while (stack.length) {
    const p = stack.pop();
    all.push(p);
    stack.push(...(kids.get(p) ?? []));
  }
  return all;
}

export function killTree(pid, signal = 'SIGTERM') {
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    return;
  }
  let pids = [pid];
  try { pids = descendants(pid); } catch {}
  for (const p of pids.reverse()) { try { process.kill(p, signal); } catch {} }
}
