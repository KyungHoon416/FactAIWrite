import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync} from 'node:fs';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {archive,analyzeBatch} from '../scripts/r56-parallel.mjs';
import {editorPlan,surfaceAgreement,styleBenefit,windowAgreement} from '../scripts/r56-proofreading.mjs';
import {editorResponse,localEditor} from '../scripts/r56-local.mjs';
import {validate as validateEditor} from '../web_starter/static/r56-editor.mjs';

const local=existsSync(archive)?{}:{skip:'R56_ZIP is required'};
const sample='업무 자료가 준비되엇습니다. 검토 내역을 확인햇습니다. 작업을 진행할 떄 누락된 항목을 읽어 봅니다. 우리는 함께 성장할수 있는 팀을 만듭니다.';
const fixed='업무 자료가 준비되었습니다. 검토 내역을 확인했습니다. 작업을 진행할 때 누락된 항목을 읽어 봅니다. 우리는 함께 성장할 수 있는 팀을 만듭니다.';
const fragments='준비되엇습니다. 작성햇습니다. 진행할 떄. 성장할수 있는.';
const repaired='준비되었습니다. 작성했습니다. 진행할 때. 성장할 수 있는.';
const bare='되엇습니다\n확인햇습니다\n떄\n성장할수';
const correctedBare='되었습니다\n확인했습니다\n때\n성장할 수';

test('optional locative contraction does not start a rewrite',async()=>{
  const original='여기에서 버스를 기다립니다.';
  const rows=[{candidates:[{id:1,n:1,end:1,target:'여기서 버스를 기다립니다.',nativeIds:[0],state:'selected'}]}];
  const out=await editorPlan({previewIds:[0],options:[{state:'pass',kind:'구절 교정'}]},rows,
    [...original],[[0,original.length]],async proposed=>{
      assert.deepEqual(proposed,[]);
      return {text:original,ids:[]};
    });
  assert.equal(out.preview,original);
});

test('a majority cannot bypass a strong change warning or Pair33',()=>{
  const labels={sem10:'insufficient',pair33:'equivalent',v1:'equivalent',v2:'equivalent',v3:'equivalent'};
  assert.ok(surfaceAgreement({labels,alerts:[]}));
  assert.ok(!surfaceAgreement({labels,alerts:['sem10']}));
  assert.ok(!surfaceAgreement({labels:{...labels,pair33:'changed'},alerts:[]}));
  assert.ok(!surfaceAgreement({labels:{},alerts:[]}));
});

test('local spans require both semantic directions and type-specific evidence',()=>{
  const labels={semantic_pair_v24:'equivalent',semantic_pair_73_v24:'equivalent',
    semantic_features_42_v24:'equivalent',pair33:'equivalent',sem10:'equivalent'};
  const baseline={preference:{editorial_rank_v50:0.2,rank_r4:0.2,rank_r5:0.2}};
  const scores={preference:{editorial_rank_v50:0.6,rank_r4:0.5,rank_r5:0.7},r54:0.9,r55:0.9};
  const proposal={labels,reverseLabels:labels,scores,alerts:[],window:'frame_nominal'};
  const agrees=extra=>windowAgreement({...proposal,...extra},baseline);
  assert.ok(agrees({}));
  assert.ok(!agrees({reverseLabels:{...labels,semantic_pair_v24:'changed'}}));
  assert.ok(!agrees({reverseLabels:undefined}));
  assert.ok(!agrees({window:'boundary_counter',scores:{...scores,preference:baseline.preference}}));
  assert.ok(!agrees({window:'spelling_dwaet',scores:{...scores,r55:0.3}}));
  assert.ok(!agrees({alerts:['sem10']}));
  assert.ok(!agrees({window:null}));
  const oneDissent={...scores,preference:{...scores.preference,rank_r5:0.19}};
  assert.ok(agrees({window:'boundary_counter',scores:oneDissent}));
  assert.ok(!agrees({window:'boundary_purpose',scores:oneDissent}));
  assert.ok(!agrees({window:'boundary_counter',scores:oneDissent,alerts:['pair33']}));
  const lexical={window:'dictionary_token',scores:{...scores,r54:0.1,r55:0.1}};
  assert.ok(agrees(lexical));
  assert.ok(!agrees({...lexical,alerts:['semantic_features_42_v24']}));
  assert.ok(!agrees({...lexical,reverseLabels:{...labels,semantic_pair_v24:'changed',semantic_pair_73_v24:'changed'}}));
});

test('style requires all five semantic judgements, three ranking gains and a concrete benefit',()=>{
  const labels={sem10:'equivalent',pair33:'equivalent',semantic_pair_v24:'equivalent',
    semantic_pair_73_v24:'equivalent',semantic_features_42_v24:'equivalent'};
  const baseline={preference:{editorial_rank_v50:0.3,rank_r4:0.4,rank_r5:0.2},style:0,purpose:0.3};
  const scores={preference:{editorial_rank_v50:0.5,rank_r4:0.6,rank_r5:0.4},style:0,purpose:0.2};
  const check=(varied,s=scores,l=labels)=>styleBenefit({varied},{scores:s,labels:l},baseline);
  assert.ok(check(true));
  assert.ok(!check(false));
  assert.ok(check(false,{...scores,style:1,purpose:0.5}));
  assert.ok(!check(true,scores,{...labels,pair33:'insufficient'}));
  assert.ok(!check(true,scores,{...labels,semantic_pair_73_v24:undefined}));
  assert.ok(!check(true,{...scores,preference:{...scores.preference,rank_r4:0.4}}));
  const span={benefit:'split',rule:'decoder47_time'};
  const proof={labels,reverseLabels:labels,scores};
  assert.ok(styleBenefit(span,proof,baseline));
  assert.ok(!styleBenefit({...span,rule:'unknown'},proof,baseline));
  assert.ok(!styleBenefit(span,{...proof,reverseLabels:undefined},baseline));
  assert.ok(!styleBenefit(span,{...proof,reverseLabels:{...labels,pair33:'changed'}},baseline));
  assert.ok(!styleBenefit(span,{...proof,scores:baseline},baseline));
});

test('R56 slot plans preserve scope, separate paragraphs and independent edits',local,async t=>{
  const lead='새로운 프로젝트는 일정과 필요한 자원을 먼저 파악하고, 동료들과 역할을 나눕니다.';
  const led='새로운 프로젝트는 먼저 일정과 필요한 자원을 파악하고, 동료들과 역할을 나눕니다.';
  const long='팀원들과 서로 다른 기준으로 업무를 검토하다 보니 판단이 늦어지는 경우가 있어, 현재는 회의를 시작하기 전에 필요한 자료와 목표를 미리 공유하고 있습니다.';
  const split=long.replace('있어,','있습니다.');
  const other='다양한 의견을 검토하다 보면 결정이 늦어지는 일이 있어, 최근에는 필요한 정보를 먼저 정리하고 팀원들과 합의한 기준에 따라 결정하고 있습니다.';
  const compound='동료들과 협업하여 어려운 문제를 해결하는 것을 중요하게 생각합니다.';
  const both=lead+'\n\n'+long, corrected=led+'\n\n'+split;
  const cases=[
    ['adverb and coordinated object',lead,led],
    ['long clause at time transition',long,split],
    ['different subject and time phrase',other,other.replace('있어,','있습니다.')],
    ['paragraph join',both,corrected],
    ['no repeated changes',corrected],
    ['one phrase survives an unsafe combined proposal',compound,compound.replace('협업하여','협업해')],
    ['protect one paragraph only',both,led+'\n\n'+long,{required:['판단이 늦어지는']}],
    ['quotes','“'+lead+'”'],
    ['conditional scope',long.replace('경우가','경우에만 의미가')],
    ['contract',lead.replace('프로젝트','계약')],
    ['no time transition',long.replace('현재는','팀에서는')],
    ['short clause','문제가 있어, 현재는 자료를 검토하고 있습니다.'],
    ['respect genre',both,undefined,{genre:'academic'}]
  ];
  const batch=await analyzeBatch(cases.map(([,text,,params])=>({text,genre:'resume',...params})),
    {all:true,reference:true,timeout:120000});
  for(const [i,[name,text,expected=text]] of cases.entries())await t.test(name,()=>{
    const result=batch[i],g=result.integration;
    const data=editorResponse(text,result);
    assert.deepEqual(result.audit56,result.reference.audit56);
    assert.equal(data.preview,expected);
    assert.equal(data.preview.split('\n\n').length,text.split('\n\n').length);
    for(const e of data.edits) {
      assert.equal(e.state,'pass');
      assert.equal(e.edit_type,'style');
      assert.equal([...text].slice(e.start,e.end).join(''),e.original);
      assert.ok(!e.original.includes('\n'));
      const c=g.rows[e.n-1].candidates.find(item=>item.id===e.id);
      assert.ok(g.reviewIds.includes(e.id));
      if(!c.styleSpan.benefit)continue;
      assert.equal(c.evidence.tier,0);
      for(const labels of [c.evidence.labels,c.evidence.reverseLabels]){
        assert.equal(Object.keys(labels).length,5);
        assert.ok(Object.values(labels).every(v=>v==='equivalent'));
      }
    }
    if(text===both && expected===corrected) {
      assert.deepEqual(data.edits.map(e=>e.rule),['decoder42_object','decoder47_time']);
      assert.ok(g.models.decoder42.document && g.models.decoder47.document);
    }
    if(text===compound)assert.ok(g.rows[0].candidates.some(c=>c.state==='held' && !c.target));
  });
});

test('paragraph plans use adjacent sentences without changing the basic review',local,async t=>{
  const first='저는 항상 공부하고, 지식을 나누는 사람입니다. 자료를 검토하고, 사례를 기록합니다.';
  const last='조직의 목표를 먼저 파악하고, 세부 계획을 세우겠습니다. 제안한 방법을 꾸준히 실천하며 조직의 성장에 기여하겠습니다.';
  const middle='입사 후 역량을 높이겠습니다. 또한 꾸준한 학습을 통해 전문성을 높이고, 동료들과 함께 성장하겠습니다.';
  const intro=first.replace('공부하고,','공부하며');
  const goal=last.replace('조직의 성장','조직 성장');
  const skill=middle.replace('꾸준한 학습을 통해 전문성을','학습을 통해 전문성을 꾸준히');
  const prefix='📝 예시회사 2026년 3월 20일.\r\n\r\n';
  const cases=[
    ['introduction and next sentence',first,intro],
    ['repeated organisation',last,goal],
    ['frequency and commitments',middle,skill],
    ['three decisions', [first,middle,last].join('\n\n'),[intro,skill,goal].join('\n\n')],
    ['preserve unicode, dates and separators',prefix+first,prefix+intro],
    ['do not use another paragraph for context',first.replace('. ','.\n\n')],
    ['quoted text','“'+first+'”'],
    ['protected term',first,undefined,{required:['공부하고']}],
    ['protected paragraph independent of the next',first+'\n\n'+last,first+'\n\n'+goal,{required:['지식을']}],
    ['other genre',first,undefined,{genre:'academic'}],
    ['already revised',intro],
    ['do not merge separate actions on a failed meaning check','저는 자료를 확인했습니다. 저는 문서를 검토했습니다.']
  ];
  const batch=await analyzeBatch(cases.map(([,text,,params])=>({text,genre:'resume',...params})),
    {all:true,reference:true,timeout:120000});
  for(const [i,[name,text,expected]] of cases.entries())await t.test(name,()=>{
    const result=batch[i],data=editorResponse(text,result);
    assert.deepEqual(result.audit56,result.reference.audit56);
    assert.equal(data.preview,result.integration.editor.preview);
    if(!expected)return assert.equal(data.rewrite,undefined);
    const plan=data.rewrite;
    assert.equal(plan.preview,expected);
    assert.notEqual(plan.preview,data.preview);
    assert.equal(plan.combinations,2**plan.changed);
    if(name==='three decisions')assert.equal(plan.combinations,8);
    let chars=[...text];
    for(const e of plan.edits.toReversed()){
      assert.equal(e.state,'pass');
      assert.equal(chars.slice(e.start,e.end).join(''),e.original);
      assert.ok(!/[\r\n]/.test(e.original+e.replacement));
      chars.splice(e.start,e.end-e.start,...e.replacement);
    }
    assert.equal(chars.join(''),expected);
  });
});

test('R56 style suggestions depend on sentence context and stay bound to the verified phrase',local,async t=>{
  const first='저는 매일 회의에 참여합니다.';
  const next='동료의 의견을 듣는 것을 중요하게 생각합니다.';
  const together=first+' '+next;
  const improved=first+' 동료의 의견을 듣는 것을 중요하게 여깁니다.';
  const prompt='앞으로 전문성을 높이고 조직의 성장에 기여하겠습니다.';
  const samples=[
    ['repeated ending in the same paragraph',together,improved],
    ['no second rewrite on the corrected document',improved,improved],
    ['no repetition across paragraph boundaries',first+'\n\n'+next],
    ['do not move repetition to the next sentence',together+' 우리는 안전도 중요하게 여깁니다.'],
    ['protected phrase',together,undefined,{required:['중요하게 생각합니다']}],
    ['respect genre',together,undefined,{genre:'academic'}],
    ['quoted statement','매일 회의를 진행합니다. “팀의 안전을 중요하게 생각합니다.”'],
    ['sensitive scope','요구 사항을 확인합니다. 계약 조건을 중요하게 생각합니다.'],
    ['preserve amounts','복지 예산 500만원을 검토합니다. 일정 관리를 중요하게 생각합니다.',
      '복지 예산 500만원을 검토합니다. 일정 관리를 중요하게 여깁니다.'],
    ['different grammatical construction and Unicode','😀 문서의 처리 절차를 점검합니다. 팀원들과 협업하여 해결책을 찾았습니다.',
      '😀 문서의 처리 절차를 점검합니다. 팀원들과 협업해 해결책을 찾았습니다.'],
    ['style and spelling coexist','기록을 확인햇습니다. 팀원들과 협업하여 해결책을 찾았습니다.',
      '기록을 확인했습니다. 팀원들과 협업해 해결책을 찾았습니다.'],
    ['keep semantic veto','검토 결과를 전달하도록 하겠습니다.'],
    ['questions never invent facts',prompt,undefined,{},2],
    ['no questions for protected sentences',prompt,undefined,{required:['전문성을']}],
    ['resume questions stay out of other genres',prompt,undefined,{genre:'general'}],
    ['existing evidence suppresses a prompt','교육에 참여합니다. 이전에는 어려웠던 코드 검증을 자동화했습니다. 전문성을 높이고 싶습니다.']
  ];
  const inputs=samples.map(([,text,,params])=>({text,genre:'resume',...params}));
  const results=await analyzeBatch(inputs,{all:true,reference:true,timeout:120000});
  for(const [i,[name,text,expected=text,,questions=0]] of samples.entries())await t.test(name,()=>{
    const result=results[i], {integration:g}=result;
    const data=editorResponse(text,result);
    assert.deepEqual(result.audit56,result.reference.audit56);
    assert.equal(data.preview,expected);
    assert.equal(data.analysis.notes.filter(n=>n.kind==='question').length,questions);
    assert.equal(g.counts.stylePassed,expected===text?0:1);
    if(text===expected)assert.equal(data.edits.length,0);
    for(const e of data.edits.filter(e=>e.edit_type==='style')){
      const matched=g.rows[e.n-1].candidates.find(c=>c.id===e.id);
      assert.equal(matched.state,'pass');
      assert.equal(matched.evidence.tier,0);
      assert.ok(matched.sources.includes('unified_editorial') && g.reviewIds.includes(e.id));
      assert.deepEqual(matched.nativeIds,[]);
      assert.equal([...text].slice(e.start,e.end).join(''),e.original);
      assert.ok(!e.original.includes('.'));
    }
  });
});

test('reference and held rewrites cannot become edits, even alongside an accepted proposal',async()=>{
  const candidates=['pass','review','held'].map((state,id)=>({
    id,n:1,end:1,state:state==='held'?'held':'selected',target:'수정'+id,nativeIds:[id]
  }));
  const audit={previewIds:[0,1],options:[{state:'pass'},{state:'review'},{state:'held'}]};
  const actual=await editorPlan(audit,[{candidates}],['글'],[[0,1]],async edits=>{
    assert.deepEqual(edits.map(e=>e.id),[0]);
    return {text:'수정0',ids:[0]};
  });
  assert.equal(actual.edits.length,1);
  assert.equal(actual.notes.length,1);
  assert.equal(actual.notes[0].text,'수정1');
});

test('client refuses held, protected, overlapping or inconsistent edits',()=>{
  const text='😀 글',edit={n:1,last:1,start:3,end:4,from:'글',to:'말',category:'문체'};
  const payload={engine:'rank56',edits:[{state:'pass'}],preview:'😀 말',analysis:{rows:[{}],notes:[]}};
  validateEditor(payload,[edit],text,[]);
  assert.throws(()=>validateEditor({...payload,edits:[{state:'review'}]},[edit],text,[]));
  assert.throws(()=>validateEditor(payload,[{...edit,category:'띄어쓰기'}],text,[]));
  assert.throws(()=>validateEditor({...payload,preview:text},[edit],text,[]));
  assert.throws(()=>validateEditor(payload,[edit],text,['글']));
  assert.throws(()=>validateEditor({...payload,edits:[...payload.edits,...payload.edits]},[edit,edit],text,[]));
});

test('actual R56 proofreading and composition',local,async t=>{
  const limit='가'.repeat(1000-[...sample].length-3)+'.\n\n';
  const combo='고객이 자료를 요청할 떄 정확한 값을 전달할수 있도록 확인햇습니다.';
  const clean='오늘은 좋은 날이었습니다. 우리는 문서를 검토했습니다. 시간이 있을 때 책을 읽습니다.';
  const facts='서류의 제출일은 2026년 12월 19일입니다. 예시소프트에서 비용 23,400원을 확인햇습니다. 테스트 결과를 입력할수 있습니다.';
  const repeated='기능 구현을 확인햇습니다. 기능 구현을 확인햇습니다.';
  const mixed='😀 작업을 검토할 떄 회의 내용을 공유햇습니다. 담당자는 계획을 사전에 미리 확인했습니다.';
  const quote='“글을 작성할 떄 참조하세요.”';
  const reference='저는 동료의 의견을 듣는 것을 중요하게 생각합니다.';
  const samples=[
    ['new spelling, vowel and spacing candidates',sample,fixed],
    ['unchanged corrected text',fixed,fixed],
    ['unchanged natural input',clean,clean],
    ['1,000 input characters can yield 1,001 output characters',limit+sample,limit+fixed],
    ['independent edits in one sentence',combo,'고객이 자료를 요청할 때 정확한 값을 전달할 수 있도록 확인했습니다.'],
    ['repeated words preserve their own offsets',repeated,'기능 구현을 확인했습니다. 기능 구현을 확인했습니다.'],
    ['emoji and all three correction categories',mixed,'😀 작업을 검토할 때 회의 내용을 공유했습니다. 담당자는 계획을 미리 확인했습니다.'],
    ['names, dates and amounts remain intact',facts,facts.replace('확인햇','확인했').replace('입력할수','입력할 수')],
    ['quoted material stays intact',quote,quote],
    ['required term locks its sentence',sample,fixed.replace('확인했습니다','확인햇습니다'),['확인햇습니다']],
    ['separate reference suggestion',reference,reference],
    ['unrelated stems and a different context',
      '제가 제출한 파일은 잘 보관되엇습니다. 업무별로 상태를 점검햇습니다. 수행할 떄 꼼꼼하게 확인하는 습관을 기릅니다. 앞으로도 꾸준히 연구할수 있기를 바랍니다.',
      '제가 제출한 파일은 잘 보관되었습니다. 업무별로 상태를 점검했습니다. 수행할 때 꼼꼼하게 확인하는 습관을 기릅니다. 앞으로도 꾸준히 연구할 수 있기를 바랍니다.'],
    ['short fragments use local spelling and spacing evidence',fragments,repaired],
    ['corrected short fragments stay unchanged',repaired,repaired],
    ['bare words on separate lines',bare,correctedBare],
    ...bare.split('\n').map((word,i)=>['isolated input '+(i+1),word,correctedBare.split('\n')[i]]),
    ['short required terms are unchanged',bare,'되었습니다\n확인햇습니다\n떄\n성장할 수',['확인햇습니다','떄']],
    ['short named rule and native proposal count once','성장할수 있습니다.','성장할 수 있습니다.'],
    ['other stems and punctuation','해결되엇습니다. 점검햇습니다! 쉴 떄. 발전할수 있나요?',
      '해결되었습니다. 점검했습니다! 쉴 때. 발전할 수 있나요?'],
    ['two short corrections in one sentence','진행할 떄 확인햇습니다.','진행할 때 확인했습니다.'],
    ['unrelated and ambiguous tokens stay intact','분할수. 역할수. 얘. 예. 성장할수록 좋다.',
      '분할수. 역할수. 얘. 예. 성장할수록 좋다.'],
    ['a negation warning still blocks a tense repair','계약은 못햇습니다.','계약은 못햇습니다.'],
    ['short text inside multi-sentence quotes remains protected','“'+fragments+'”','“'+fragments+'”'],
    ['protected number and offset','12개를 확인햇습니다.','12개를 확인했습니다.'],
    ['mixed script and protected syntax','https://example.test/확인햇습니다. \u0060보호할 떄\u0060','https://example.test/확인햇습니다. \u0060보호할 떄\u0060']
  ];
  const requests=samples.map(([,text,,required=[]])=>({text,genre:'resume',required}));
  const results=await analyzeBatch(requests,{all:true,reference:true,timeout:120000});
  for(const [i,[name,text,expected]] of samples.entries())await t.test(name,()=>{
    const result=results[i];
    assert.deepEqual(result.audit56,result.reference.audit56);
    const data=editorResponse(text,result);
    assert.equal(data.preview,expected);
    assert.ok(data.edits.every(e=>e.state==='pass'));
    assert.ok(!('audit56' in data || 'integration' in data));
    let replay=[...text];
    for(const e of data.edits.toReversed()){
      assert.equal(replay.slice(e.start,e.end).join(''),e.original);
      replay.splice(e.start,e.end-e.start,...e.replacement);
    }
    assert.equal(replay.join(''),expected);
    if(text===mixed)assert.deepEqual(data.edits.map(e=>e.edit_type),['spelling','spelling','style']);
    if(text===reference)assert.equal(data.analysis.notes.length,1);
    if(text===sample && !requests[i].required.length)assert.equal(data.edits.length,4);
    if(text===fragments || (text===bare && !requests[i].required.length)){
      assert.deepEqual(data.edits.map(e=>e.edit_type),['spelling','spelling','spelling','spacing']);
      const checked=result.integration.rows.flatMap(r=>r.candidates.filter(c=>c.surface));
      assert.equal(checked.length,4);
      assert.ok(checked.every(c=>c.evidence.shortForm&&!c.evidence.reasons.length));
      assert.ok(checked.some(c=>c.evidence.alerts.length),'preserve original model warnings for inspection');
      const gap=checked.find(c=>c.evidence.shortForm==='gap');
      if(text===bare)assert.ok(['gap_42_v29','gap_73_v29'].every(n=>gap.sources.includes(n)));
    }
  });
});

test('R56 morphology, local evidence and polarity checks across genres',local,async t=>{
  const cases=[
    ['ending and modal','general','친구와 간식을 나눳습니다. 책을 읽을수 있도록 조명을 켰습니다.',
      '친구와 간식을 나눴습니다. 책을 읽을 수 있도록 조명을 켰습니다.'],
    ['contraction and purpose','business','계약 금액이 결정됬습니다. 물품을 준비하는데 필요한 비용을 조사합니다.',
      '계약 금액이 결정됐습니다. 물품을 준비하는 데 필요한 비용을 조사합니다.'],
    ['counter with unanimous semantic evidence','academic','관측 구간을 세 곳 씩 정했다. 결과는 표에 정리되어졌다.',
      '관측 구간을 세 곳씩 정했다. 결과는 표에 정리되었다.',[],'boundary_counter'],
    ['word decoders support a short sentence','general','몇일 전에 집을 청소했습니다. 집으로 오는길에 꽃을 샀습니다.',
      '며칠 전에 집을 청소했습니다. 집으로 오는 길에 꽃을 샀습니다.',[],'dictionary_token'],
    ['keep a strong word-level veto','general','몇일 전에 만났습니다.'],
    ['literal hugs and conjunction','general','아버지가 아이를 꼭 안았다. 직원이 강아지 안았다. 업무를 준비하는데 문제가 생겼습니다.'],
    ['quoted boundaries','general','“몇일 전에 집으로 오는길에 봤습니다.” 집으로 가는 길에 강아지를 안았다.'],
    ['negative auxiliary','academic','측정값의 차이가 크지 안았다.'],
    ['negation in a quotation','academic','“측정값의 차이가 크지 안았다.”'],
    ['protected auxiliary','academic','측정값의 차이가 크지 안았다.',undefined,['안았다']],
    ['correct negative','academic','크기가 작지 않았다.'],
    ['protected spans','general','기록을 세 곳 씩 보낸다. 몇일 전에 만났습니다.',undefined,['세 곳 씩','몇일 전에']],
    ['dates and correct spacing','general','주문 내역은 2026년 5월 12일에 확인했습니다. 두 명씩 입장합니다. 사람들은 씩씩하게 걷습니다.']
  ];
  const batch=cases.map(([,genre,text,,required=[]])=>({genre,text,required}));
  const results=await analyzeBatch(batch,{all:true,reference:true,timeout:90000});
  for(const [i,[name,,text,expected=text,,window]] of cases.entries())await t.test(name,()=>{
    const result=results[i],data=editorResponse(text,result);
    assert.deepEqual(result.audit56,result.reference.audit56);
    assert.equal((data.rewrite||data).preview,expected);
    assert.ok(data.edits.every(e=>e.state==='pass'));
    const warnings=data.analysis.notes.filter(note=>note.kind==='polarity');
    if(name==='negative auxiliary'){
      assert.equal(warnings.length,1);
      assert.match(warnings[0].reason,/않았다/);
      assert.equal(data.analysis.rows[0].state,'의미 확인 필요');
      assert.equal(data.edits.length,0);
      const [choice]=data.choices;
      assert.equal([...text].slice(choice.start,choice.end).join(''),'안았다');
      assert.equal(choice.replacement,'않았다');
      validateEditor(data,[],text,[]);
      for(const replacement of ['하였다','않았다.',''])assert.throws(()=>validateEditor(
        {...data,choices:[{...choice,replacement}]},[],text,[]));
      assert.throws(()=>validateEditor(data,[],text,['크지 안았다']));
    }else {
      assert.equal(warnings.length,0);
      assert.deepEqual(data.choices,[]);
    }
    if(window)assert.ok(result.integration.rows[0].candidates.some(c=>
      c.evidence.window===window && c.state==='pass' && !c.evidence.reasons.length));
  });
});

test('paragraph overlays retain basic corrections and reversible offsets across genres',local,async t=>{
  const pair='또한 자료를 검토합니다. 또한 결과를 공유합니다.';
  const reduced='또한 자료를 검토합니다. 결과를 공유합니다.';
  const prefix='📌 기록을 확인햇습니다.\r\n\r\n';
  const launch='새 상품을 판매할 계획입니다. 첫 판매 장소는 시장입니다. 준비 작업을 시작합니다.';
  const record='조사 결과를 정리했습니다. 현장에서 참여자 명단을 확인했습니다. 담당자가 기록을 보관합니다.';
  const long='팀원들과 서로 다른 기준으로 업무를 검토하다 보니 판단이 늦어지는 경우가 있어, 현재는 회의를 시작하기 전에 필요한 자료와 목표를 미리 공유하고 있습니다.';
  const split=long.replace('있어,','있습니다.');
  const intro='저는 관람객의 동선을 관찰하고, 동료의 의견을 반영하는 사람입니다. 매일 안내 자료를 점검하고, 자주 묻는 질문을 따로 모읍니다.';
  const cases=[
    ['repeated discourse cue','general',pair,reduced],
    ['same block','business','자료를 확인햇습니다. 또한 안내문을 정리합니다. 또한 내용을 공유합니다.',
      '자료를 확인했습니다. 또한 안내문을 정리합니다. 내용을 공유합니다.'],
    ['academic pair','academic','그리고 기록을 분석했다. 그리고 자료를 정리했다.','그리고 기록을 분석했다. 자료를 정리했다.'],
    ['length-changing edit before cue','general','친구와 함께 성장할수 있는 모임입니다. '+pair,'친구와 함께 성장할 수 있는 모임입니다. '+reduced],
    ['two blocks','general',prefix+pair,prefix.replace('햇','했')+reduced],
    ['split before cue','resume',long+'\n\n'+pair,split+'\n\n'+reduced],
    ['split after cue','resume',pair+'\n\n'+long,reduced+'\n\n'+split],
    ['protected cue after split','resume',long+'\n\n'+pair,null,['또한 결과를']],
    ['possessive phrase','resume',intro,intro.replace('하고,','하며')],
    ['protected cue','general',pair,null,['또한 결과를']],
    ['parallel descriptions','business',prefix+launch,
      prefix.replace('햇','했')+launch.replace('입니다. 첫','이며, 첫')],
    ['past coordination','resume',prefix+record,
      prefix.replace('햇','했')+record.replace('했습니다. 현장','했고 현장')],
    ...(()=>{
      const draft='문서를 확인햇습니다.\n수업을 시작했습니다. 과정이 끝났습니다. 두 교사가 현장에서 자료를 정리했습니다.';
      return [
        ['place the scene before the subject','business',draft,
          draft.replace('햇','했').replace('두 교사가 현장에서','현장에서 두 교사가')],
        ['do not relocate a protected subject','business',draft,null,['두 교사가']],
        ['do not move a negative predicate','business',draft.replace('정리했습니다','정리하지 않았습니다')],
        ['do not move a conditional clause','business',draft.replace('정리했습니다','정리하면 됩니다')]
      ];
    })(),
    ['separate future intention','resume',prefix+record.replace('확인했습니다','확인할 예정입니다')],
    ['do not join a negative action','resume',prefix+record.replace('확인했습니다','확인하지 않았습니다')],
    ['do not join across a protected name','resume',prefix+record,null,['참여자 명단']],
    ['keep clean input unchanged','resume',prefix.replace('햇','했')+record],
    ['avoid carrying a shopkeeper over to an implicit narrator','general',
      prefix+'주인은 봉투를 건네주었습니다. 집에 가는 길에 선물을 샀습니다. 가방을 열지 않았습니다.'],
    ['keep an animal separate from the next action','general',
      prefix+'창가에는 새 두 마리가 앉아 있었습니다. 기다리는 동안 책을 읽었습니다. 비가 오지 않았습니다.'],
    ...(()=>{
      const lead='내용을 확인햇습니다.\n수업을 시작했습니다. 과정이 끝났습니다. ';
      const fixed=lead.replace('햇','했');
      const pace='행사를 보느라 발걸음이 점점 느려졌습니다.';
      return [
        ['keep a participant with the activity','resume',lead+'매주 친구들과 작업 내용을 검토하며 의견을 나눕니다.',
          fixed+'친구들과 매주 작업 내용을 검토하며 의견을 나눕니다.'],
        ['retain the number of collaborators','resume',lead+'동료 세 명과 함께 주문 내역을 표시하는 화면을 설계했습니다.',
          fixed+'주문 내역을 표시하는 화면은 동료 세 명과 함께 설계했습니다.'],
        ['keep the comparison direction','academic',lead+'오전에는 건물의 실내 온도가 다른 공간보다 높았다.',
          fixed+'오전에는 다른 공간보다 건물의 실내 온도가 높았다.'],
        ['keep the scope of an adverb','general',lead+pace,fixed+pace.replace('발걸음이 점점','점점 발걸음이')],
        ['do not move a protected phrase','general',lead+pace,null,['발걸음이 점점']],
        ['do not split coordinated objects','resume',lead+'매주 사과와 배를 살펴보고 기록을 남깁니다.'],
        ['keep an explicit denial separate','general',lead+'아이들과 운동장을 걷지 않았습니다.'],
        ['do not turn an obligation into an action','general',lead+'원본을 읽고 잠시 내용을 확인해야 합니다.'],
        ['protect a counted study group','academic',lead+'조사 대상은 면적이 비슷한 세 지역이다.',null,['세 지역']],
        ['do not topicalize a protected result','resume',lead+'동료 두 명과 함께 시간을 표시하는 화면을 만들었습니다.',null,['동료 두 명']],
        ['do not move frequency over negation','resume',lead+'매주 동료들과 일정을 확인하지 않았습니다.']
      ];
    })(),
    ['keep protected descriptions','business',prefix+launch,null,['판매 장소']],
    ['leave clean descriptions alone','business',prefix.replace('햇','했')+launch],
    ['do not join across lines','business',prefix+launch.replace('. 첫','.\n첫')],
    ['paragraph boundary','general',pair.replace('. ','.\n')],
    ['idempotent','general',reduced]
  ];
  const batch=cases.map(([,genre,text,,required=[]])=>({genre,text,required}));
  const results=await analyzeBatch(batch,{all:true,reference:true,timeout:90000});
  for(const [i,[name,,text,expected]] of cases.entries())await t.test(name,()=>{
    const data=editorResponse(text,results[i]);
    assert.deepEqual(results[i].audit56,results[i].reference.audit56);
    if(!expected)return assert.equal(data.rewrite,undefined);
    assert.equal(data.rewrite?.preview,expected);
    let replay=[...text];
    for(const e of data.rewrite.edits.toReversed()){
      assert.equal(replay.slice(e.start,e.end).join(''),e.original);
      replay.splice(e.start,e.end-e.start,...e.replacement);
    }
    assert.equal(replay.join(''),expected);
    for(const base of data.edits)assert.ok(data.rewrite.edits.some(e=>e.id===base.id && e.replacement===base.replacement));
    if(name==='two blocks')assert.equal(data.rewrite.combinations,4);
    if(name==='split before cue'){
      assert.equal(data.edits[0].rule,'decoder47_time');
      assert.equal(data.rewrite.edits.at(-1).n,3);
      assert.equal(data.rewrite.edits.at(-1).last,3);
      assert.equal(data.rewrite.combinations,4);
    }
  });
});

test('phase 10: productive endings, connective boundaries, roles and author intent',local,async t=>{
  const samples=[
    ['plain past with different stems','academic','부품 검사가 완료됬다. 조사가 시작됬다. 원인이 확인됬다.',
      '부품 검사가 완료됐다. 조사가 시작됐다. 원인이 확인됐다.'],
    ['resource after an object','business','부품을 고치는데 필요한 시간은 2시간입니다. 화물을 옮기는데 필요한 인력은 세 명입니다.',
      '부품을 고치는 데 필요한 시간은 2시간입니다. 화물을 옮기는 데 필요한 인력은 세 명입니다.'],
    ['connective and unrelated predicate','general','그가 노래를 부르는데 비가 왔다. 글을 쓰는데 좋은 생각이 떠올랐다. 집에 가는데 필요한 사람이 불렀다.'],
    ['quoted past','general','“행사가 연기됬다.”라는 기사를 봤습니다. 회의는 취소되지 않았습니다.'],
    ['protected past','academic','실험은 4월에 완료됐다. 심사 일정은 연기됬다.',undefined,['연기됬다']],
    ['separate companies and causality','business','자료를 확인햇습니다.\n해뜰물류는 6월 3일에 40상자를 배송했습니다. 다온상점은 30상자를 반품했습니다. 배송이 늦어졌기 때문에 계약을 연장하지 않았습니다.'],
    ['person and implicit buyer','general','시료를 확인햇습니다.\n수리공은 자전거를 고쳤습니다. 집으로 돌아가는 길에 빵을 샀습니다. 비가 오면 소풍을 가지 않습니다.'],
    ['contracted verbs need explicit intent','general','체육관에서 다리를 움직이는 시간을 가졌습니다. 운동장에서 공을 던지는 시간을 가졌습니다.']
  ];
  const results=await analyzeBatch(samples.map(([,genre,text,,required=[]])=>({text,genre,required})),
    {all:true,reference:true,timeout:90000});
  for(const [i,[name,,text,expected=text.replace('햇습니다','했습니다'),required=[]]] of samples.entries())
    await t.test(name,()=>{
      const result=results[i],data=editorResponse(text,result);
      assert.deepEqual(result.audit56,result.reference.audit56);
      assert.equal(data.preview,expected);
      assert.equal(data.rewrite,undefined);
      if(name==='contracted verbs need explicit intent'){
        assert.deepEqual(data.choices.map(c=>c.replacement),['움직였습니다','던졌습니다']);
        validateEditor(data,[],text,required);
        const altered=structuredClone(data);
        altered.choices[0].replacement='움직이지 않았습니다';
        assert.throws(()=>validateEditor(altered,[],text,required));
      }else assert.deepEqual(data.choices,[]);
    });
});

test('HTTP review requires consent, rejects metadata, and isolates cancelled requests',async()=>{
  let calls=0;
  const server=localEditor({analyze:async(_,{signal})=>{
    calls++;
    if(calls===1)await new Promise(resolve=>signal.addEventListener('abort',resolve));
    throw Error('private failure contents');
  }});
  function request({url='/api/rank56',body={text:'로컬 시험'},headers={}}={}){
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{
      socket:{localPort:8056},method:'POST',url,headers:{host:'127.0.0.1:8056',
        origin:'http://127.0.0.1:8056','x-ai-consent':'review-once-v1','content-type':'application/json',...headers}});
    const res=Object.assign(new EventEmitter(),{setHeader(){},writeHead(status){this.status=status;}});
    const result=new Promise(resolve=>{res.end=data=>resolve({status:res.status,data});});
    server.emit('request',req,res);
    return {res,result};
  }
  for(const headers of [{origin:'https://example.test'},{host:'example.test'},{'x-ai-consent':''},{authorization:'Bearer test'}])
    assert.equal((await request({headers}).result).status,403);
  assert.equal((await request({body:{text:'내용',filename:'local.txt'}}).result).status,400);
  assert.equal((await request({body:{text:'가'.repeat(1001)}}).result).status,400);
  assert.equal((await request({url:'/api/ai-review'}).result).status,405);
  assert.equal(calls,0);
  const first=request();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await request().result).status,429);
  first.res.emit('close');
  assert.equal((await first.result).status,503);
  const second=await request().result;
  assert.equal(second.status,503);
  assert.doesNotMatch(second.data,/private|로컬 시험/);
  assert.equal(calls,2);
});
