import test from 'node:test';
import assert from 'node:assert/strict';
import { createSerialQueue } from '../core/serial-queue.js';

test('serial queue waits for each asynchronous write before starting the next', async () => {
    const enqueue = createSerialQueue();
    const order = [];
    let release;
    let markStarted;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { markStarted = resolve; });
    const first = enqueue(async () => {
        order.push('first-start');
        markStarted();
        await gate;
        order.push('first-end');
    });
    const second = enqueue(async () => order.push('second'));
    await started;
    assert.deepEqual(order, ['first-start']);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(order, ['first-start', 'first-end', 'second']);
});

test('serial queue continues after a failed transaction without overlapping writes', async () => {
    const enqueue = createSerialQueue();
    const order = [];
    await assert.rejects(enqueue(async () => {
        order.push('failed');
        throw new Error('storage failed');
    }), /storage failed/);
    await enqueue(async () => order.push('recovered'));
    assert.deepEqual(order, ['failed', 'recovered']);
});

test('serial queue rejects non-function tasks', () => {
    const enqueue = createSerialQueue();
    assert.throws(() => enqueue(null), /task must be a function/);
});

test('flush waits for all previously queued transactions', async () => {
    const enqueue = createSerialQueue();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let completed = false;
    enqueue(async () => {
        await gate;
        completed = true;
    });
    const flushed = enqueue.flush();
    await Promise.resolve();
    assert.equal(completed, false);
    release();
    await flushed;
    assert.equal(completed, true);
});
