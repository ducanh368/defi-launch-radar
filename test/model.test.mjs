// The tests check the thing that actually matters: that a row's implied value follows from the four
// factors the row publishes, and that two runs of the model write the same bytes. Everything else is
// downstream of those two facts.
//
//   node --test

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, growthAt, isPreToken, multipleAt, parseSnapshot } from '../src/model.ts';

const snapshotPath = fileURLToPath(new URL('../examples/snapshot.json', import.meta.url));
const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, radar } = buildRadar(snapshot);

test('every watchlist slug is priced', () => {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  assert.deepEqual(missing, [], `missing: ${missing.join(', ')}`);
  assert.equal(radar.census.watchlist_covered, snapshot.watchlist.length);
});

test('ranks run 1..N exactly once, in falling implied value', () => {
  assert.equal(board.length, radar.census.priced);
  board.forEach((row, i) => assert.equal(row.rank, i + 1, `row ${i} ranks ${row.rank}`));
  for (let i = 1; i < board.length; i += 1) {
    assert.ok(board[i].implied_value_usd <= board[i - 1].implied_value_usd, `row ${i + 1} outranks row ${i}`);
  }
});

test('no priced row already has a token', () => {
  const byslug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  for (const row of board) assert.ok(isPreToken(byslug.get(row.slug)), `${row.slug} already trades`);
});

test('every row re-prices from the factors it publishes', () => {
  const price = radar.evidence.price;
  for (const row of board) {
    const uncapped = row.tvl_usd * row.m_size * row.g_growth * row.p_launch;
    const implied = Math.max(1, Math.round(Math.min(uncapped, row.tvl_usd * 2.5)));
    assert.equal(implied, row.implied_value_usd, `${row.slug}: ${implied} != ${row.implied_value_usd}`);
    // and those factors are the fitted curve's own numbers, not typed in
    assert.equal(Math.round(multipleAt(price, row.tvl_usd) * 1e6) / 1e6, row.m_size, `${row.slug} multiple drifted`);
    assert.equal(Math.round(growthAt(price, row.tvl_usd, row.change_7d) * 1e6) / 1e6, row.g_growth, `${row.slug} growth drifted`);
  }
});

test('the board holds together on its own terms', () => {
  assert.equal(boardIssue(board, snapshot), null);
});

test('the fitted curve beats a flat multiple on rows it never saw', () => {
  const price = radar.evidence.price;
  assert.ok(price.multiple_heldout > 0 && price.multiple_heldout_flat > 0);
  assert.ok(price.multiple_heldout < price.multiple_heldout_flat, `curve x${price.multiple_heldout} vs flat x${price.multiple_heldout_flat}`);
  assert.ok(price.band_low < 1 && price.band_high > 1, 'the residual band does not straddle 1');
});

test('the verdicts are a workable minority, not a slogan', () => {
  const { farm, marginal, skip } = radar.counts;
  assert.equal(farm + marginal + skip, board.length);
  assert.ok(farm > 0, 'nothing is worth farming: the economics have stopped discriminating');
  assert.ok(farm < board.length * 0.5, `${farm} of ${board.length} rows are FARM`);
});

test('two runs of the model produce identical bytes', () => {
  const again = buildRadar(snapshot);
  assert.equal(JSON.stringify(again.board), JSON.stringify(board));
  assert.equal(JSON.stringify(again.radar), JSON.stringify(radar));
});

test('every farm step is a sentence with a cost and a time', () => {
  for (const row of board) {
    assert.ok(row.farm_steps.length >= 3 && row.farm_steps.length <= 12, `${row.slug} has ${row.farm_steps.length} steps`);
    for (const step of row.farm_steps) {
      assert.ok(step.length >= 20 && step.length <= 600, `${row.slug} has a step of ${step.length} chars`);
      assert.match(step, /Cost: .+\. Time: .+\./, `${row.slug}: "${step.slice(0, 60)}…"`);
    }
  }
});
