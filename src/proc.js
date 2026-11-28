import { spawn } from 'node:child_process';

/** Run a process without a shell; resolves with stdout/stderr, rejects on non-zero. */
export function run(command, args, { timeoutMs = 0, maxBuffer = 64 * 1024 * 1024, onLine, onStderrLine } = {}) {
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

    // Line readers for callers that want output as it arrives (ffmpeg -progress
    // on stdout, showinfo on stderr).
    const makeFeeder = (callback) => {
      let pending = '';
      const feed = (chunk) => {
        pending += chunk.toString('utf8');
        const parts = pending.split('\n');
        pending = parts.pop();
        for (const line of parts) callback(line.replace(/\r$/, ''));
      };
      feed.flush = () => {
        if (!pending) return;
        const rest = pending;
        pending = '';
        callback(rest.replace(/\r$/, ''));
      };
      return feed;
    };
    const feedOut = onLine ? makeFeeder(onLine) : null;
    const feedErr = onStderrLine ? makeFeeder(onStderrLine) : null;

    child.stdout.on('data', (d) => {
      outLen += d.length;
      if (outLen <= maxBuffer) out.push(d);
      feedOut?.(d);
    });
    child.stderr.on('data', (d) => {
      errLen += d.length;
      if (errLen <= maxBuffer) err.push(d);
      feedErr?.(d);
    });

    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      reject(Object.assign(e, { command, args }));
    });

    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      feedOut?.flush();
      feedErr?.flush();
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (code === 0) {
        resolve({ stdout, stderr, code });
      } else {
        const reason = timedOut ? 'timed out' : signal ? `signal ${signal}` : `exit ${code}`;
        const error = new Error(`${command.split('/').pop()} ${reason}`);
        Object.assign(error, { command, args, code, stderr, stdout, timedOut });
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
