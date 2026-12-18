// Opt-in acceptance check on the actual local browser + member stack.
// Keep measurements inside each page's clock. Include the consent dialog
// and two animation frames after the populated review view becomes visible.
import assert from 'node:assert/strict';
import { cases } from './r56-member-cases.mjs';

const distribution = values => {
  const v = [...values].sort((a,b)=>a-b);
  return {n:v.length,mean:Math.round(v.reduce((a,b)=>a+b,0)/v.length),
    p50:v[Math.ceil(v.length*.5)-1],p95:v[Math.ceil(v.length*.95)-1],
    max:v.at(-1),over3000:v.filter(x=>x>3000).length};
};

async function submit(page,origin,round,size,group) {
  const $ = selector=>page.locator(selector);
  const option = ['cv','business','general','blog'][(round+(size===500?1:0))%4];
  const genre = ({cv:'resume',blog:'general'})[option] || option;
  const source = size===500 ? cases[genre] :
    [...(cases[genre]+'\n'+cases.general)].slice(0,999).join('')+'.';
  assert.equal([...source].length,size);
  await $('#source').fill(source);
  await $('#genre').selectOption(option);
  await page.evaluate(()=>{
    const get = id=>document.getElementById(id);
    window.clickTiming = {};
    const timing = window.clickTiming;
    get('review').addEventListener('click',()=>{timing.start=performance.now();},{once:true,capture:true});
    function confirmed(event) {
      if (!event.target.closest('#confirm-review')) return;
      document.removeEventListener('click',confirmed,true);
      timing.consent = performance.now();
      function frame() {
        if (get('editor-view').dataset.stage==='review' && get('preview').textContent &&
            get('preview').getClientRects().length && get('list').querySelector('[role=checkbox]')) {
          requestAnimationFrame(()=>{timing.end=performance.now();});
        } else if (performance.now()-timing.consent<45000) requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }
    document.addEventListener('click',confirmed,true);
  });
  const url=origin+'/api/rank56';
  const reply=page.waitForResponse(r=>r.url()===url,{timeout:48000});
  await $('#review').click();
  await $('#confirm-review').click();
  const response=await reply;
  assert.equal(response.status(),200);
  const data=await response.json();
  await page.waitForFunction(()=>window.clickTiming.end>0,null,{timeout:45000});
  const t=await page.evaluate(()=>window.clickTiming);
  assert.ok(t.start>0 && t.consent>=t.start && t.end>t.consent);
  assert.ok(data.original===source && data.engine==='rank56' && data.analysis.rank56Calls===1);
  assert.ok(data.preview===source.replaceAll('확인햇습니다','확인했습니다'));
  assert.ok(await $('#preview').textContent()===data.preview);
  assert.equal(await $('#preview u').count(),data.edits.length);
  const timing=response.request().timing();
  const result={group,round,size,genre,engineMs:data.analysis.elapsed,
    httpMs:Math.ceil(timing.responseEnd-timing.requestStart),consentMs:Math.ceil(t.end-t.consent),
    clickMs:Math.ceil(t.end-t.start),rank56:data.analysis.rank56Calls};
  console.log('SAMPLE',JSON.stringify(result));
  await $('#sample-back').click();
  await $('#editor-view[data-stage="input"]').waitFor();
  return result;
}

export async function measureLatency({page,newPage,origin,login,readUsage,requests,failures,send}) {
  const samples=[];
  const check=async(tab,size)=>{
    const u=await readUsage(tab);
    assert.equal(u.review_count,20);
    assert.equal(u.chars,size*20);
    assert.equal(u.reserved_count+u.reserved_credits+u.credit_reviews,0);
  };
  for(let n=1;n<=20;n++) samples.push(await submit(page,origin,n,1000,'single'));
  await check(page,1000);
  const desktop=await newPage(),mobile=await newPage();
  await login(desktop,origin);
  await login(mobile,origin);
  await mobile.setViewportSize({width:390,height:844});
  for(let n=1;n<=20;n++) samples.push(...await Promise.all([
    submit(desktop,origin,n,1000,'paired'),submit(mobile,origin,n,500,'paired')
  ]));
  await check(desktop,1000);
  await check(mobile,500);
  const audit=await send('audit');
  assert.equal(audit.peak,2);
  assert.equal(audit.succeeded,60);
  assert.equal(audit.runs,60);
  assert.equal(audit.active+audit.released+audit.legacy+audit.cancelled,0);
  assert.equal(requests.length,60);
  assert.ok(requests.every(path=>path==='/api/rank56'));
  assert.deepEqual(failures,[]);
  for(const [group,size] of [['single',1000],['paired',1000],['paired',500]]) {
    const groupRows=samples.filter(r=>r.group===group && r.size===size);
    const stats=Object.fromEntries(['engineMs','httpMs','consentMs','clickMs'].map(k=>
      [k,distribution(groupRows.map(x=>x[k]))]));
    console.log('STATS',JSON.stringify({group,size,...stats}));
  }
  console.log('AUDIT',JSON.stringify(audit));
  assert.equal(samples.filter(s=>s.clickMs>3000).length,0);
  console.log('PASS all 60 measured clicks finished within 3 seconds');
}
