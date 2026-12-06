import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { WorkerSimHost } from '../../public/js/battle/simHost.js';

function makeMockWorker(handler) {
  const w = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    terminated: false,
    postMessage({ id, method, args }) {
      queueMicrotask(async () => {
        if (w.terminated) return;
        try {
          const value = await handler(method, args);
          w.onmessage?.({ data: { id, value } });
        } catch (err) {
          w.onmessage?.({ data: { id, error: { code: 'ERR', message: err.message } } });
        }
      });
    },
    terminate() { w.terminated = true; },
  };
  return w;
}

describe('WorkerSimHost fieldMeta freshness on mid-combat reconnect', () => {
  it('merges spawn events into cached _meta.units and supports explicit refreshMeta() RPC', async () => {
    let refreshedUnits = [
      { id: 1, kind: 'op', side: 'ally', defId: 'op_1', x: 2.5, y: 2.5 },
      { id: 2, kind: 'enemy', side: 'enemy', defId: 'en_1', x: 6.5, y: 2.5 },
    ];
    const host = new WorkerSimHost({
      workerFactory: () => makeMockWorker((method) => {
        if (method === 'start') {
          return {
            snap: { fieldId: 'f1', t: 0, units: [] },
            ev: [],
            slices: [],
            state: { time: 0, tickCount: 0, finished: false },
            meta: { fieldId: 'f1', units: [] },
            players: {},
            meter: { lp: 0 },
          };
        }
        if (method === 'step') {
          return {
            snap: { fieldId: 'f1', t: 2, units: [[1, 2.5, 2.5, 1000, 1000]] },
            ev: [['spawn', { id: 1, kind: 'op', side: 'ally', defId: 'op_1', x: 2.5, y: 2.5 }]],
            slices: [],
            state: { time: 2, tickCount: 60, finished: false },
            players: {},
            meter: { lp: 0 },
          };
        }
        if (method === 'fieldMeta') {
          return { fieldId: 'f1', units: refreshedUnits };
        }
        return {};
      }),
    });

    await host.start({ fieldId: 'f1', players: [] });
    assert.equal(host.battle.fieldMeta().units.length, 0);

    await host.step(60, {});
    // Even before refreshMeta(), spawn events are merged into cached _meta.units.
    assert.equal(host.battle.fieldMeta().units.length, 1);
    assert.equal(host.battle.fieldMeta().units[0].id, 1);

    // Explicit refreshMeta() pulls the complete live fieldMeta after silent catch-up.
    await host.refreshMeta();
    assert.equal(host.battle.fieldMeta().units.length, 2);
    assert.equal(host.battle.fieldMeta().units[1].defId, 'en_1');

    host.stop();
  });
});
