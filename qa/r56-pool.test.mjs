import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { archive } from '../scripts/r56-parallel.mjs';
import { runMemberReview } from '../scripts/r56-service.mjs';
import { openMemberPool } from '../scripts/r56-pool.mjs';
import { cases } from './r56-member-cases.mjs';

const local = existsSync(archive) ? {} : {skip:'Supply R56_ZIP for real inference'};
const withoutTime = response => {
  const {elapsed,...analysis}=response.analysis;
  assert.ok(elapsed>=0);
  return {...response,analysis};
};

test('warm members match isolated inference and release assets on cancellation and shutdown',local,async()=>{
  const scratch=mkdtempSync(join(tmpdir(),'r56-pool-check-'));
  const keys=['TEMP','TMP','TMPDIR'];
  const previous=keys.map(k=>process.env[k]);
  let pool;
  try {
    for (const key of keys) process.env[key]=scratch;
    const a={text:cases.business,genre:'business',required:['해솔상점']};
    const b={text:cases.resume,genre:'resume',required:['도서관']};
    const expected=withoutTime(await runMemberReview(a));
    pool=await openMemberPool();
    const assets=()=>{
      const dirs=readdirSync(scratch);
      assert.equal(dirs.length,2);
      for (const dir of dirs) {
        assert.match(dir,/^factai-r56-pool-/);
        const root=join(scratch,dir);
        const files=readdirSync(root,{recursive:true,withFileTypes:true}).filter(f=>f.isFile());
        assert.ok(files.length>0);
        for (const f of files) {
          assert.match(f.name,/\.(json|pt)$/);
          assert.equal(statSync(join(f.parentPath,f.name)).nlink,1);
        }
      }
      return dirs.sort();
    };
    const baseline=assets();
    const run=(input,signal)=>runMemberReview(input,signal,pool);
    const check = result => assert.ok(isDeepStrictEqual(withoutTime(result),expected));
    check(await run(a));
    for (const pair of [[a,b],[b,a]]) {
      const results=await Promise.all(pair.map(input=>run(input)));
      check(results[pair.indexOf(a)]);
      const other=results[pair.indexOf(b)];
      assert.ok(other.original===b.text && !JSON.stringify(other).includes('해솔상점'));
      assert.equal(other.analysis.rank56Calls,1);
    }
    assert.deepEqual(assets(),baseline);
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),200);
    try {
      await assert.rejects(run(b,controller.signal),{name:'AbortError'});
    } finally { clearTimeout(timer); }
    // A cancelled process group must be replaced, with no stale frames.
    const after=await Promise.all([run(a),run(a)]);
    after.forEach(check);
    assert.equal(assets().filter(d=>baseline.includes(d)).length,1);
    const inflight=assert.rejects(run(a),{message:'R56 review unavailable'});
    await pool.close();
    await inflight;
    await assert.rejects(run(b),{message:'R56 review unavailable'});
    assert.deepEqual(readdirSync(scratch),[]);
  } finally {
    await pool?.close();
    keys.forEach((key,i)=>{
      if (previous[i]===undefined) delete process.env[key];
      else process.env[key]=previous[i];
    });
    rmdirSync(scratch);
  }
});
