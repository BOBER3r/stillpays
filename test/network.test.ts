import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outcome, sendWhenReady, whenCaughtUp } from '../src/network.js';

test('a payment that failed on the network is not a success', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ result: { status: 'FAILED', ledger: 7 } }));
  assert.deepEqual(await outcome('h'), { status: 'FAILED', ledger: 7 });
});

test('waits until the network knows the payment', async (t) => {
  const answers = ['NOT_FOUND', 'SUCCESS'];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ result: { status: answers.shift(), ledger: 8 } }));
  assert.deepEqual(await outcome('h'), { status: 'SUCCESS', ledger: 8 });
});

test('TRY_AGAIN_LATER means that nothing was sent yet', async () => {
  const answers = ['TRY_AGAIN_LATER', 'PENDING'];
  assert.deepEqual(await sendWhenReady(async () => ({ status: answers.shift()! })), { status: 'PENDING' });
  assert.equal(answers.length, 0);
});

test('asks again when a server does not know the last transaction yet, but not forever', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async <T>(work: Promise<T>) => {
    for (let i = 0; i < 40; i++) { await Promise.resolve(); t.mock.timers.tick(1000); }
    return work;
  };
  let asked = 0;
  const late = async () => { if (++asked < 3) throw new Error('Error(Contract, #10)'); return 'ready'; };
  assert.equal(await settle(whenCaughtUp(late)), 'ready');
  asked = -100;
  await assert.rejects(settle(whenCaughtUp(late)), /#10/);
  assert.equal(asked, -96);
});
