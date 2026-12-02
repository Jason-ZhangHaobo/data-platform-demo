import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicationReader, observePublication, publicationPollNeeded } from '../../web/src/publication-read.ts';
import { shouldObserveOpsPublication } from '../../web/src/ops-publication.ts';
const deferred = () => { let resolve, reject; const promise = new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject}; };

test('publication refresh is single-flight and failures preserve existing data until explicit retry', async () => {
  const first=deferred(), second=deferred(), values=[], errors=[]; let calls=0;
  const reader=createPublicationReader({read:()=> (++calls===1 ? first.promise : second.promise),onValue:v=>values.push(v),onError:e=>errors.push(e.message)});
  const a=reader.refresh(), b=reader.refresh(); assert.equal(a,b);
  first.reject(Error('synthetic outage')); await a;
  assert.equal(calls,1);assert.deepEqual(values,[]);assert.deepEqual(errors,['synthetic outage']);
  const c=reader.refresh();second.resolve({release:'existing'});await c;
  assert.equal(calls,2);assert.deepEqual(values,[{release:'existing'}]);
  reader.close();await reader.refresh();assert.equal(calls,2);
});
test('late reads cannot overwrite a confirmed write or a different task',async()=>{
  const old=deferred(), next=deferred(), values=[], errors=[];let calls=0;
  const reader=createPublicationReader({read:()=> (++calls===1 ? old.promise : next.promise),onValue:v=>values.push(v),onError:e=>errors.push(e)});
  const a=reader.refresh();await Promise.resolve();
  reader.invalidate();const b=reader.refresh();next.resolve('confirmed current');await b;
  old.resolve('obsolete');await a;
  assert.deepEqual(values,['confirmed current']);assert.deepEqual(errors,[]);
  const pending=deferred();const stopped=createPublicationReader({read:()=>pending.promise,onValue:v=>values.push(v),onError:e=>errors.push(e)});
  const c=stopped.refresh();stopped.close();pending.reject(Error('late failure'));await c;
  assert.deepEqual(values,['confirmed current']);assert.deepEqual(errors,[]);
});
test('polling ends for terminal releases, complete batches, and an empty history',()=>{
  assert.equal(publicationPollNeeded({runs:[]}),false);
  for(const status of ['CANCELLED','ROLLED_BACK','FAILED','ROLLED_BACK_LOCAL','SUPERSEDED_LOCAL','FAILED_LOCAL'])assert.equal(publicationPollNeeded({release:{status},runs:[{status:'SCHEDULED'}]}),false);
  assert.equal(publicationPollNeeded({release:{status:'ACTIVE_LOCAL'},runs:[{status:'SUCCEEDED'},{status:'FAILED'}]}),false);
  assert.equal(publicationPollNeeded({release:{status:'ACTIVE_LOCAL'},runs:[{status:'SUCCEEDED'},{status:'RUNNING'}]}),true);
});
test('rejected adoption enters the error state and later explicit refresh can recover',async()=>{
 let reads=0,accepted=[],errors=[];
 const reader=createPublicationReader({read:async()=>++reads,onValue:value=>{if(value===1)throw Error('invalid projection');accepted.push(value);},onError:error=>errors.push(error.message)});
 await reader.refresh();assert.deepEqual(errors,['invalid projection']);assert.deepEqual(accepted,[]);
 await reader.refresh();assert.deepEqual(accepted,[2]);assert.equal(reads,2);reader.close();
});

test('foreground observation pauses in the background, coalesces in-flight reads and uses a fixed budget', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const visibility = new EventTarget();
  visibility.visibilityState = 'visible';
  const setVisibility = state => {
    visibility.visibilityState = state;
    visibility.dispatchEvent(new Event('visibilitychange'));
  };
  const first = deferred();
  let reads = 0;
  const stop = observePublication(() => ++reads === 1 ? first.promise : undefined, visibility);
  t.after(stop);
  setVisibility('hidden');
  t.mock.timers.tick(60_000);
  assert.equal(reads, 0);
  setVisibility('visible');
  t.mock.timers.tick(4_000);
  assert.equal(reads, 1);
  setVisibility('hidden');
  setVisibility('visible');
  t.mock.timers.tick(60_000);
  assert.equal(reads, 1);
  first.resolve();
  await Promise.resolve();
  for (const delay of [10_000,20_000,30_000]) {
    t.mock.timers.tick(delay);
    await Promise.resolve();
  }
  assert.equal(reads, 4);
  setVisibility('hidden');
  setVisibility('visible');
  t.mock.timers.tick(120_000);
  assert.equal(reads, 4);
});

test('operations observes only the original active publication or its unsettled receipts', () => {
  for (const status of ['WAITING_SCHEDULER', 'RUNNING_CLOUD_TEST', 'ACTIVE_CLOUD_TEST']) {
    assert.equal(shouldObserveOpsPublication({status}),true);
  }
  assert.equal(shouldObserveOpsPublication({status:'COMPLETED_CLOUD_TEST',monitoringVerified:false}),true);
  assert.equal(shouldObserveOpsPublication({status:'COMPLETED_CLOUD_TEST',failureSettlement:'PENDING'}),true);
  assert.equal(shouldObserveOpsPublication({status:'COMPLETED_CLOUD_TEST',monitoringVerified:true}),false);
  assert.equal(shouldObserveOpsPublication({status:'COMPLETED_CLOUD_TEST',failureSettlement:'CONFIRMED'}),false);
  assert.equal(shouldObserveOpsPublication({status:'STOPPED',monitoringVerified:false}),false);
  assert.equal(shouldObserveOpsPublication(),false);
});
