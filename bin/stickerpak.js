#!/usr/bin/env node
import { main } from '../src/cli.js';
import { c } from '../src/ui.js';

// Piping into `head` and friends closes our streams; that is not an error.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err) => {
    if (err && err.code === 'EPIPE') process.exit(0);
  });
}

main(process.argv.slice(2))
  .then((result) => {
    if (result && result.exitCode) process.exit(result.exitCode);
  })
  .catch((err) => {
    const isUsage = err.kind === 'usage';
    process.stderr.write(`\n${isUsage ? c.yellow('usage:') : c.red('error:')} ${err.message}\n`);
    process.exit(isUsage ? 2 : 1);
  });
