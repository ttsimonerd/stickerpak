/** Tiny terminal UI helpers. Status goes to stderr so stdout stays clean JSON. */

let colorOn = (() => {
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') return false;
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== '0') return true;
  if (process.env.TERM === 'dumb') return false;
  return true;
})();

export function setColor(flag) {
  if (flag === true) colorOn = true;
  if (flag === false) colorOn = false;
}

const paint = (code) => (s) => (colorOn ? `\u001b[${code}m${s}\u001b[0m` : String(s));

export const c = {
  bold: paint('1'),
  dim: paint('2'),
  red: paint('31'),
  green: paint('32'),
  yellow: paint('33'),
  blue: paint('34'),
  magenta: paint('35'),
  cyan: paint('36'),
  grey: paint('90')
};

export const sym = {
  ok: '✓',
  fail: '✗',
  warn: '!',
  dot: '•',
  arrow: '→',
  up: '↑'
};

export function humanBytes(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) {
    const kb = n / 1024;
    return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
  }
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function humanDuration(ms) {
  if (ms === null || ms === undefined) return '?';
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 2 : 1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${(s - m * 60).toFixed(0)}s`;
}

export function pad(s, len) {
  const str = String(s);
  // Emoji and CJK double-wide characters make naive padding ragged.
  let width = 0;
  for (const ch of str) width += ch.codePointAt(0) > 0x1100 ? 2 : 1;
  return str + ' '.repeat(Math.max(0, len - width));
}

export function table(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length)));
  const line = (cells) => cells.map((cell, i) => pad(cell ?? '', widths[i] + 2)).join('').trimEnd();
  const out = [c.bold(line(headers))];
  out.push(c.grey(widths.map((w) => '─'.repeat(w + 1)).join(' ')));
  for (const row of rows) out.push(line(row));
  return out.join('\n');
}

export const log = {
  header(title, subtitle) {
    process.stderr.write(`\n${c.bold(title)}${subtitle ? ` ${c.grey(subtitle)}` : ''}\n`);
  },
  info(msg) {
    process.stderr.write(`${msg}\n`);
  },
  step(msg) {
    process.stderr.write(`${c.cyan(sym.arrow)} ${msg}\n`);
  },
  detail(msg) {
    process.stderr.write(`  ${c.grey(msg)}\n`);
  },
  ok(msg) {
    process.stderr.write(`${c.green(sym.ok)} ${msg}\n`);
  },
  fail(msg) {
    process.stderr.write(`${c.red(sym.fail)} ${msg}\n`);
  },
  warn(msg) {
    process.stderr.write(`${c.yellow(sym.warn)} ${msg}\n`);
  },
  label(key, value) {
    process.stderr.write(`  ${c.grey(pad(key, 14))}${value}\n`);
  }
};

// ---------------------------------------------------------------- progress

/** Strip ANSI sequences so a string can be measured. */
export function plainText(value) {
  return String(value).replace(/\u001b\[[0-9;]*m/g, '');
}

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/**
 * One live status line for a batch of slow work: how many files are done, how
 * far the encoder is through the current file, what it is trying at the moment,
 * and how long this file has been running.
 *
 * The bar is honest: each file contributes its real encoded-frame fraction
 * (see `fraction()`, fed by ffmpeg), never a timer or a guess. When stderr is
 * not a terminal every method is a no-op, so piped output and --json stay
 * byte-identical.
 */
export function createProgress({ total = 1, stream = process.stderr } = {}) {
  const live = Boolean(stream.isTTY);
  let done = 0;
  let partial = 0;
  let label = '';
  let stage = '';
  let frame = 0;
  let startedAt = 0;
  let timer = null;
  let shown = false;

  const columns = () => stream.columns || 80;
  const barWidth = () => Math.max(8, Math.min(24, columns() - 64));
  const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`);

  const build = () => {
    const width = barWidth();
    // Files finished, plus the real fraction of the one ffmpeg is writing.
    const units = done + (label ? partial : 0);
    const filled = Math.min(width, Math.round((units / Math.max(1, total)) * width));
    const head = label && filled < width ? 1 : 0;
    const bar =
      c.green('█'.repeat(filled)) +
      (head ? c.cyan('█') : '') +
      c.grey('░'.repeat(Math.max(0, width - filled - head)));
    const spin = label ? `${SPINNER[frame % SPINNER.length]} ` : '';
    // Give the status whatever is left after the bar, counter, name and clock
    // instead of guessing a fixed width.
    const pct = label && partial > 0 ? ` ${c.bold(`${Math.round(partial * 100)}%`)}` : '';
    const room = Math.max(0, columns() - 1 - width - 41 - plainText(pct).length);
    const extra = stage && room >= 8 ? `${c.grey(' · ')}${c.grey(clip(stage, room))}` : '';
    const secs = label && startedAt ? `${c.grey(' · ')}${c.grey(humanDuration(Date.now() - startedAt))}` : '';
    const what = label ? `${c.grey(spin)}${clip(label, 20)}${pct}${extra}${secs}` : c.grey('done');
    return `  ${bar} ${c.bold(`${done}/${total}`)}  ${what}`;
  };

  const draw = () => {
    if (!live) return;
    let line = build();
    if (plainText(line).length > columns() - 1) {
      stage = '';
      line = build();
    }
    try {
      stream.write(`\r\u001b[2K${line}`);
    } catch {
      return; // closed terminal
    }
    shown = true;
  };

  const tick = () => {
    if (!timer) {
      timer = setInterval(() => {
        frame += 1;
        draw();
      }, 90);
      timer.unref?.();
    }
  };

  return {
    /** Start drawing for one file. */
    begin(name) {
      if (!live) return;
      label = String(name);
      stage = '';
      partial = 0;
      startedAt = Date.now();
      tick();
      draw();
    },
    /** What the encoder is doing right now, e.g. "q87 · 388 KB ✓". */
    status(text) {
      if (!live) return;
      stage = String(text);
      draw();
    },
    /** Real encoder progress for the file in flight, 0..1. */
    fraction(value) {
      if (!live) return;
      const next = Math.max(0, Math.min(1, Number(value) || 0));
      if (Math.abs(next - partial) < 0.005) return;
      partial = next;
      draw();
    },
    /** Erase the line so a normal log line can be printed in its place. */
    clear() {
      if (!live || !shown) return;
      try {
        stream.write('\r\u001b[2K');
      } catch {
        /* ignore */
      }
      shown = false;
    },
    /** One file finished. */
    complete() {
      if (!live) return;
      done = Math.min(total, done + 1);
      label = '';
      stage = '';
      partial = 0;
      startedAt = 0;
      this.clear();
      draw();
    },
    /** Clear the line and stop animating. Safe to call twice. */
    finish() {
      if (!live) return;
      this.clear();
      if (timer) clearInterval(timer);
      timer = null;
    }
  };
}

