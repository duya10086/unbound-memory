import test from 'node:test';
import assert from 'node:assert/strict';
import { createAsyncTaskTracker, createLifecycleGuard } from '../core/lifecycle.js';

test('lifecycle generation invalidates asynchronous work after deactivate and reactivation', () => {
    const lifecycle = createLifecycleGuard();
    const first = lifecycle.activate();
    assert.equal(lifecycle.isCurrent(first), true);
    lifecycle.deactivate();
    assert.equal(lifecycle.isCurrent(first), false);
    const second = lifecycle.activate();
    assert.notEqual(second, first);
    assert.equal(lifecycle.isCurrent(first), false);
    assert.equal(lifecycle.isCurrent(second), true);
});

test('async task tracker flush waits for active handlers and releases on rejection', async () => {
    const tracker = createAsyncTaskTracker();
    let release;
    const pending = tracker.track(() => new Promise(resolve => { release = resolve; }));
    assert.equal(tracker.activeCount, 1);
    let flushed = false;
    const flush = tracker.flush().then(() => { flushed = true; });
    await Promise.resolve();
    assert.equal(flushed, false);
    release('done');
    await pending;
    await flush;
    assert.equal(flushed, true);
    assert.equal(tracker.activeCount, 0);

    await assert.rejects(tracker.track(async () => { throw new Error('handler failed'); }), /handler failed/);
    await tracker.flush();
    assert.equal(tracker.activeCount, 0);
});
