import { spawn } from 'node:child_process';

/** Run a process without a shell; resolves with stdout/stderr, rejects on non-zero. */
export function run(command, args, { timeoutMs = 0, maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }

    const out = [];
    const err = [];
    let outLen = 0;
    let errLen = 0;
    let timedOut = false;

    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, timeoutMs)
      : null;

    child.stdout.on('data', (d) => {
      outLen += d.length;
      if (outLen <= maxBuffer) out.push(d);
    });
    child.stderr.on('data', (d) => {
      errLen += d.length;
      if (errLen <= maxBuffer) err.push(d);
    });

    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      reject(Object.assign(e, { command, args }));
    });

    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (code === 0) {
        resolve({ stdout, stderr, code });
      } else {
        const reason = timedOut ? 'timed out' : signal ? `signal ${signal}` : `exit ${code}`;
        const error = new Error(`${command.split('/').pop()} ${reason}`);
        Object.assign(error, { command, args, code, stderr, stdout });
        reject(error);
      }
    });
  });
}

/** Trim ffmpeg's noisy stderr into something worth showing a human. */
export function lastErrorLines(stderr, limit = 6) {
  if (!stderr) return '';
  const lines = stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('libav') && !l.startsWith('built with'));
  return lines.slice(-limit).join('\n');
}
