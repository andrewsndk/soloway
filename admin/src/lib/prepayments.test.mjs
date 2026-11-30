import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const source=fs.readFileSync(new URL('./prepayments.ts',import.meta.url),'utf8').replace(/^import .*$/gm,'');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {addPrepayments,prepaymentsInRange}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const rows=[14950,14950,6480,6590].map((amount,i)=>({id:String(i),amount,payment_method:i===3?'card':'cash',payment_date:'2026-11-29'}));
test('Four payments are 42970, cash 36380 and card 6590; no extra visits',()=>{
 const before={received:1790,cash:700,card:1090,expected:0};
 assert.deepEqual(addPrepayments(before,rows),{received:44760,cash:37080,card:7680,expected:0,prepaid:42970});
 assert.deepEqual(before,{received:1790,cash:700,card:1090,expected:0});
});
test('Included once on payment date, including adjacent month/year boundaries',()=>{
 assert.equal(addPrepayments({received:0,cash:0,card:0},[...rows,rows[0]]).received,42970);
 assert.equal(prepaymentsInRange(rows,'2026-11-29').length,4);
 assert.equal(prepaymentsInRange(rows,'2026-11-30').length,0);
 assert.equal(prepaymentsInRange(rows,'2026-12-01','2026-12-31').length,0);
 assert.equal(prepaymentsInRange(rows,'2026-01-01','2026-12-31').length,4);
 assert.equal(prepaymentsInRange(rows,'2026-12-01','2026-11-01').length,0);
});
