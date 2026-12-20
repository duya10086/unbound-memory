import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, appendTurn, applyOperations, forkSession, retrieve, getLiveState, rebuildStateIndex } from '../memory-core.js';
import { parseMemoryBlocks, buildMemoryInjection } from '../protocol.js';
import { makeBaseSnapshot, makeDeltaSnapshot, replaySnapshotChain } from '../snapshot-chain.js';

const event = (proposition, extra = {}) => ({ recordType:'event', proposition, truthStatus:'confirmed', visibility:'reader_known', confidence:0.9, sourceRefs:[], ...extra });

test('chat databases reject cross-session access', () => {
  const db=createDatabase('a');
  assert.throws(()=>appendTurn(db,'b',{role:'user',content:'x'}),/会话隔离/);
  assert.throws(()=>retrieve(db,'b','x'),/会话隔离/);
});

test('copy inherits a point-in-time snapshot and then diverges', () => {
  const a=createDatabase('a');
  applyOperations(a,'a',[{op:'add_record',data:event('before copy')}]);
  const b=forkSession(a,'a','b');
  applyOperations(a,'a',[{op:'add_record',data:event('only a')}]);
  applyOperations(b,'b',[{op:'add_record',data:event('only b')}]);
  assert.ok(retrieve(b,'b','',{audience:'author'}).some(x=>x.proposition==='before copy'));
  assert.ok(!retrieve(b,'b','',{audience:'author'}).some(x=>x.proposition==='only a'));
  assert.ok(!retrieve(a,'a','',{audience:'author'}).some(x=>x.proposition==='only b'));
});

test('character-scoped knowledge is filtered by POV', () => {
  const db=createDatabase('a');
  applyOperations(db,'a',[
    {op:'add_record',data:event('Lin knows the passage',{recordType:'knowledge',subjectId:'lin',visibility:'character_scoped'})},
    {op:'add_record',data:event('Zhou knows the passage',{recordType:'knowledge',subjectId:'zhou',visibility:'character_scoped'})}
  ]);
  assert.equal(retrieve(db,'a','passage',{audience:'character',povCharacterId:'lin'}).length,1);
});

test('state projection can be rebuilt from branch records', () => {
  const db=createDatabase('a');
  applyOperations(db,'a',[{op:'add_record',data:event('at the inn',{recordType:'state'})}]);
  assert.equal(getLiveState(db,'a')[0].proposition,'at the inn');
  rebuildStateIndex(db,'a',db.activeBranchId);
  assert.equal(getLiveState(db,'a')[0].proposition,'at the inn');
});

test('valid machine block is stripped while prose remains', () => {
  const parsed=parseMemoryBlocks('story\n<UNBOUND_MEMORY_V1>{"ops":[]}</UNBOUND_MEMORY_V1>');
  assert.equal(parsed.clean,'story');
  assert.equal(parsed.blocks[0].ok,true);
});

test('malformed machine block is stripped and retained for review', () => {
  const parsed=parseMemoryBlocks('story\n<UNBOUND_MEMORY_V1>{bad}</UNBOUND_MEMORY_V1>');
  assert.equal(parsed.clean,'story');
  assert.equal(parsed.blocks[0].ok,false);
});

test('prompt distinguishes author knowledge from character knowledge', () => {
  const prompt=buildMemoryInjection([]);
  assert.match(prompt,/作者知道不等于人物知道/);
});

test('delta snapshots replay to the latest database', () => {
  const db=createDatabase('a');
  const base=makeBaseSnapshot(db,'base');
  applyOperations(db,'a',[{op:'add_record',data:event('new fact')}]);
  const delta=makeDeltaSnapshot(db,{snapshotId:'delta',parentSnapshotId:'base',parentSequence:0,parentDepth:0});
  const restored=replaySnapshotChain([delta,base]);
  assert.ok(retrieve(restored,'a','new fact',{audience:'author'}).some(x=>x.proposition==='new fact'));
});


test('legacy machine blocks are removed from text and multimodal prompt content', async () => {
  const { stripMemoryBlocksFromPrompt } = await import('../protocol.js');
  const chat = [
    { role: 'assistant', content: 'visible prose\\n<UNBOUND_MEMORY_V1>{"ops":[]}</UNBOUND_MEMORY_V1>' },
    { role: 'user', content: [
      { type: 'text', text: 'question <UNBOUND_MEMORY_V1>{bad}</UNBOUND_MEMORY_V1>' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
    ] },
    { role: 'assistant', content: 'ordinary text remains' },
  ];
  assert.equal(stripMemoryBlocksFromPrompt(chat), 2);
  assert.equal(chat[0].content, 'visible prose');
  assert.equal(chat[1].content[0].text, 'question');
  assert.deepEqual(chat[1].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } });
  assert.equal(chat[2].content, 'ordinary text remains');
});
