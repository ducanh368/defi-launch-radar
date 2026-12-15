#!/usr/bin/env node
// DeFi Launch Radar — turn a frozen DefiLlama snapshot into a priced, static board.
//
//   node src/cli.ts --input examples/snapshot.json --out dist
//   open dist/index.html
//
// It reads the snapshot, fits the model (see src/model.ts), writes `data.js` and `board.json`, and
// copies the page from `web/` beside them, so the output is a folder you can open from disk or drop
// on any static host. No install step, no network at build time, no framework.
//
// What the snapshot must look like is documented in examples/README.md: an `as_of`, a `floor_usd`,
// a `protocols` array of the ten fields DefiLlama's /protocols endpoint returns, and a `watchlist`
// of slugs. Anything else is refused with a message rather than half-priced.

import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './model.ts';

const here = fileURLToPath(new URL('..', import.meta.url));

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'defi-launch-radar\n\n' +
      '  node src/cli.ts --input <snapshot.json> [--out <dir>]\n\n' +
      '  --input   a DefiLlama snapshot, or a directory holding snapshot.json\n' +
      '  --out     where the site goes (default: dist)\n\n' +
      'It writes index.html, app.css, app.js, data.js and board.json into --out.\n',
  );
  process.exit(0);
}

const inputArg = arg('input', join(here, 'examples', 'snapshot.json'));
const inputFile = inputArg.endsWith('.json') ? resolve(inputArg) : resolve(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`defi-launch-radar: no snapshot at ${inputFile}\n`);
  process.exit(2);
}
const out = resolve(arg('out', 'dist'));
const web = join(here, 'web');
if (!existsSync(join(web, 'index.html'))) {
  process.stderr.write(`defi-launch-radar: web/index.html is missing from ${here}\n`);
  process.exit(2);
}

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);

// The board prices itself from published factors in three places (here, the browser, and the
// tests). If they ever disagree, the page is lying to whoever reads it, so refuse to write it.
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`defi-launch-radar: the model produced a board that does not hold together: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'data.js'), dataScript(radar));
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board }, null, 2)}\n`);
cpSync(web, out, { recursive: true });

const price = radar.evidence.price;
const odds = radar.evidence.odds;
process.stdout.write(
  `defi-launch-radar: ${radar.census.protocols} protocols, ${radar.census.pre_token} with no token, ${radar.census.priced} priced\n` +
    `  verdicts   ${radar.counts.farm} FARM, ${radar.counts.marginal} MARGINAL, ${radar.counts.skip} SKIP\n` +
    `  multiple   x${price.multiple_heldout} held out, against x${price.multiple_heldout_flat} for a flat multiple\n` +
    `  odds       AUC ${odds.auc} across ${odds.auc_folds.length} folds, on ${odds.rows} protocols\n` +
    `  implied    $${(radar.totals.implied_usd / 1e9).toFixed(3)}B over $${(radar.totals.tvl_usd / 1e9).toFixed(2)}B of TVL\n` +
    `  wrote      ${join(out, 'index.html')} (+ data.js, board.json, app.css, app.js)\n`,
);
process.stdout.write('\nTop five:\n');
for (const row of board.slice(0, 5)) {
  process.stdout.write(
    `  ${String(row.rank).padStart(3)}  ${row.name.slice(0, 34).padEnd(34)}  $${(row.tvl_usd / 1e6).toFixed(1)}M TVL` +
      `  ->  $${(row.implied_value_usd / 1e6).toFixed(2)}M implied  ${row.verdict}\n`,
  );
}
