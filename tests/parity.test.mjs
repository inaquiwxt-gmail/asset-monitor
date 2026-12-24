import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Only load configuration. Neither the Worker fetch handler nor Python's main runs.
const root = new URL('../', import.meta.url);
const source = readFileSync(new URL('worker/worker.js', root), 'utf8');
const worker = structuredClone(runInNewContext(source.split('export default')[0] + '\nASSETS'));
const snapshot = JSON.parse(execFileSync('python3', ['-B', '-c', `
import json, runpy
print(json.dumps(runpy.run_path('scripts/update_data.py')['ASSETS']))
`], { cwd: root, encoding: 'utf8' }));

function rules(asset) {
  // Ignore prose only. New pricing or trigger fields must match by default.
  const { subtitle, anchor_label, dca_text, note, triggers, ...config } = asset;
  return {
    ...config,
    triggers: triggers.map(({ desc, tag, ...rule }) => rule),
  };
}

test('Worker and snapshot have the same assets', () => {
  assert.deepEqual(Object.keys(worker).sort(), Object.keys(snapshot).sort());
});

for (const [key, asset] of Object.entries(worker)) {
  test(`${key} uses identical quote sources, ordered thresholds and execution keys`, () => {
    assert.deepEqual(rules(asset), rules(snapshot[key]));
    const ids = asset.triggers.map(t => t.id);
    assert.equal(new Set(ids).size, ids.length, 'duplicate tier IDs would share execution records');
  });
}
