import test from 'node:test';
import assert from 'node:assert/strict';
import { completedSubscriptionVisit, subscriptionLabel } from './subscriptions.ts';
import { invalidateSubscriptions } from './subscription-cache.ts';

test('Old package visits remain 9 and 10; new package starts with its own first visit',()=>{
 const old=Array.from({length:10},(_,i)=>({id:'old-'+i,status:'Завершено'}));
 const current=[{id:'current',status:'Завершено'},{id:'planned',status:'Підтверджено'}];
 assert.equal(completedSubscriptionVisit(old,'old-8'),9);
 assert.equal(completedSubscriptionVisit(old,'old-9'),10);
 assert.equal(completedSubscriptionVisit(current,'current'),1);
 assert.equal(completedSubscriptionVisit(current,'old-9'),null);
 assert.equal(completedSubscriptionVisit(current,'planned'),null);
});
test('Cancelled and pending visits do not consume an ordinal',()=>{
 const rows=[{id:'cancelled',status:'Скасовано'},{id:'done',status:'Завершено'},{id:'new',status:'Нове'}];
 assert.equal(completedSubscriptionVisit(rows,'done'),1);
 assert.equal(completedSubscriptionVisit(rows,'cancelled'),null);
 assert.equal(completedSubscriptionVisit(rows),null);
 assert.equal(subscriptionLabel('hour_3',1,10),'Абонемент ★ використано 1/10');
});
test('Status edits refresh both booking-bound and current package counters',()=>{
 const keys=[];invalidateSubscriptions({invalidateQueries:({queryKey})=>{keys.push(queryKey[0]);return Promise.resolve();}});
 for(const key of ['client-subscription','booking-subscription','subscription-visits','subscription-first-booking','clients-with-stats'])assert.ok(keys.includes(key));
});
