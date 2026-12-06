// Started detached by `pst exec`. If pst disappears (SIGKILL, which no handler
// sees), its locks are gone with its connections, but the test command would
// keep running against a database another run may now take. So the watchdog
// stops the command's whole tree. It exits on its own when the command ends.
//   node watchdog.js <pst pid> <child pid>

import { killTree } from './child.js';

const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

const [parent, child] = process.argv.slice(2).map(Number);
const timer = setInterval(() => {
  if (!isAlive(child)) { clearInterval(timer); return; }
  if (!isAlive(parent)) {
    clearInterval(timer);
    killTree(child, 'SIGTERM');
    setTimeout(() => { if (isAlive(child)) killTree(child, 'SIGKILL'); }, 5000);
  }
}, 500);
