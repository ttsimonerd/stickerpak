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

