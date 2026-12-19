// Local only. Pipe one JSON { text, genre, required } into node scripts/r56-parallel.mjs.
// --all runs the bundled neural models too. --full prints the private audit and evidence.
// By default only counts and timings leave the process.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { networkBridge, networkJobs, integrate } from './r56-networks.mjs';

// The dedicated service gets the byte-preserving allowlist from deploy/r56.
// Local work and QA always require the complete, authenticated handoff.
export const runtimeHash = '94d6545296537f9d7308f65ce7a710f50f3745a28267a735628317259ff5c6b4';
const zipHash = process.env.R56_BUNDLE==='runtime' ? runtimeHash :
  'b777b3be6ee6d70ea10b856355cb2ce0526f1b4ef81969d88b957191f5867d4e';
export const archive = resolve(process.env.R56_ZIP || join(homedir(), 'Downloads/HWT_FULL_v5_r56.zip'));
const venv = fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
const python = process.env.R56_PYTHON || (existsSync(venv) ? venv : 'python3');

// Only the supplied JSON and tensor assets materialize, in a private temporary directory.
async function prepare(zip, all) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(zip)) hash.update(chunk);
  if (hash.digest('hex') !== zipHash) throw Error('R56 원본 ZIP의 SHA-256이 다릅니다.');
  const dir = mkdtempSync(join(tmpdir(), 'factai-r56-weights-'));
  try {
    const base = 'HWT_WORK_HANDOFF/hwt_engine_v50/';
    const paths = ['clre/*.json','clre/*.pt'];
    if (all) paths.push('models/*.json','models/*.pt','r15_experiment/*.json','r15_experiment/*.pt');
    execFileSync('unzip', ['-q', zip, ...paths.map(p => base+p), '-d',dir]);
    return {dir, resource: join(dir,base,'clre')};
  } catch (err) {
    rmSync(dir, {recursive: true, force: true});
    throw err;
  }
}

// CPython is only the binding to the supplied PyTorch engine. No service or local
// proofreading adapters are imported. All request data travels over private pipes.
const bridge = String.raw`
import sys, os, json, re, time, types, importlib.machinery, cProfile
def offline(event, args):
    if event in ('socket.connect','socket.getaddrinfo','socket.sendto','socket.bind'):
        raise PermissionError('local inference only')
sys.addaudithook(offline)
sys.path.insert(0, sys.argv[1] + "/HWT_WORK_HANDOFF/hwt_engine_v50")
# zipimport reads the original source; its sibling weights need filesystem paths.
class Resources:
    @staticmethod
    def find_spec(fullname, path, target=None):
        if fullname.startswith("clre."):
            spec = importlib.machinery.PathFinder.find_spec(fullname, path)
            if spec and not spec.submodule_search_locations:
                spec.origin = os.path.join(sys.argv[2], os.path.basename(spec.origin))
                return spec
sys.meta_path.insert(0, Resources)
# The release excludes the training corpus. Only the original generator
# directory constant is imported by unified_editorial.load_generator().
if ${process.env.R56_BUNDLE==='runtime'?'True':'False'}:
    from pathlib import Path
    config=types.ModuleType('clre.train_style_generator_v50')
    config.MODEL=Path(sys.argv[2]).parent/'models/style_generator_v50'
    sys.modules[config.__name__]=config
from clre import audit48 as engine
${networkBridge}

def read():
    return json.loads(sys.stdin.readline())

def send(data):
    print(json.dumps(data, ensure_ascii=False, allow_nan=False), flush=True)

def join_rank(text, required, genre):
    # Give only this request's original rank functions their two precomputed inputs.
    # The modules, function bytecode, branch order, scoring and vetoes stay intact.
    scope = vars(engine).copy()
    for key in ['rank'] + ['rank' + str(i) for i in range(49,57)]:
        f = scope[key]
        scope[key] = types.FunctionType(f.__code__, scope, key, f.__defaults__, f.__closure__)
    def receive_rows(source, terms):
        if source != text or terms != required:
            raise ValueError('input mismatch')
        send({'end': time.monotonic_ns()})
        rows, phrases = read()
        scope['generate'] = phrases.__getitem__
        return rows
    scope['detect'] = receive_rows
    try:
        return scope['rank56'](text, required, genre)
    finally:
        scope.clear()

send('ready')
while True:
    line = sys.stdin.readline()
    if not line: break
    job, text, required, genre, trace, *payload = json.loads(line)
    if trace:
        profiler = cProfile.Profile()
        profiler.enable()
    started = time.monotonic_ns()
    if job.startswith('net:'):
        try:
            result = network_job(job, text, required, genre, *payload)
        except Exception as exc:
            import traceback
            frames = traceback.extract_tb(exc.__traceback__)
            send({'failure':type(exc).__name__,'at':[f.name+':'+str(f.lineno) for f in frames[-4:]]})
            break
    elif job == 'diagnosis':
        result = engine.detect(text, required)
    elif job == 'phrases':
        # Deduplicate computation, not sentence positions. The original ranker
        # decides which rows may consume a proposal and enforces protected spans.
        sentences = dict.fromkeys(m[0] for m in re.finditer(engine.line, text))
        result = {s:engine.generate(s) for s in sentences}
        del sentences
    elif job in ('structure','reference'):
        if payload:
            from clre import generate39, retry40, review45, structure47
            decoders={'decoder39':generate39.decode,'decoder40':retry40.decode,'decoder42':review45.decode,
                      'decoder47':structure47.decode,'net56':engine.decode56}
            def calls(f):
                return f.cache_info().hits+f.cache_info().misses
            before={k:calls(f) for k,f in decoders.items()}
        rank = join_rank if job == 'structure' else engine.rank56
        data = rank(text, required, genre)
        result = {'audit56':data['audit56'], 'retry40':data['retry40'], 'review45':data['review45']}
        if payload:
            result['stages'] = {k:data[k]['rows'] for k in ('generation39','structure47')}
            result['stages']['decodes']={k:calls(f)-before[k] for k,f in decoders.items()}
            result['stages']['spans']=[m.span() for m in re.finditer(engine.line,text)]
        del data
    else:
        raise ValueError('unknown stage')
    reply = {'start': started, 'end': time.monotonic_ns(), 'value': result}
    if trace:
        profiler.disable()
        reply['calls'] = {os.path.basename(e.code.co_filename)[:-3]+'.'+e.code.co_name:e.callcount
            for e in profiler.getstats() if hasattr(e.code, 'co_filename') and '/clre/' in e.code.co_filename
            and e.code.co_name in ('margin','role','score','decode','decode56','forward','encode',
                                    'generate','predict','predict54','predict55','check','agree','rank56')}
        del profiler
    send(reply)
    for name, key in [('pair19','encode'), ('gen30','decode'), ('review21','predict'), ('editorial_rank','bucket')]:
        module = sys.modules.get('clre.' + name)
        if module: getattr(module,key).cache_clear()
    re.purge()
    del line, text, required, result, reply, payload
`;

function worker(zip, dir) {
  const child = spawn(python, ['-I', '-B', '-X', 'utf8', '-c', bridge, zip, dir], {
    cwd: dir,
    env: {PATH: process.env.PATH, HOME: homedir(), OMP_NUM_THREADS: '1', MKL_NUM_THREADS: '1',
          OPENBLAS_NUM_THREADS: '1', VECLIB_MAXIMUM_THREADS: '1'},
    stdio: ['pipe', 'pipe', 'pipe']
  });
  // Engine errors may contain input fragments. Never forward raw stderr.
  child.stderr.resume();
  child.stdin.on('error', () => {});
  child.on('error', () => {});
  const stopped = new Promise(resolve => child.once('close', resolve));
  const stream = createInterface({input: child.stdout, crlfDelay: Infinity})[Symbol.asyncIterator]();
  async function next() {
    const {value, done} = await stream.next();
    if (done) throw Error('R56 실행이 중단됐습니다. Python과 PyTorch 환경을 확인해 주세요.');
    try { return JSON.parse(value); } catch { throw Error('R56 작업 응답을 해석할 수 없습니다.'); }
  }
  return {
    ready: next().then(x => { if (x !== 'ready') throw Error('R56 초기화 실패'); }),
    async send(value) {
      child.stdin.write(JSON.stringify(value) + '\n');
      const result = await next();
      if (result?.failure) throw Error(value[0] + ' ' + result.failure + ' ' + result.at.join(' > '));
      return result;
    },
    async close() {
      if (child.exitCode === null) child.kill();
      await stopped;
    }
  };
}

export function validate(request) {
  const {text, genre = 'general', required = []} = request ?? {};
  if (typeof text !== 'string' || !text.trim() || [...text].length > 1000 || !text.isWellFormed())
    throw Error('원문은 1~1,000자로 입력해 주세요.');
  if (!['resume','business','academic','general'].includes(genre)) throw Error('문서 유형을 확인해 주세요.');
  if (!Array.isArray(required) || required.length > 100 ||
      required.some(k => typeof k !== 'string' || !k.trim() || !text.includes(k) || !k.isWellFormed()))
    throw Error('보호어를 확인해 주세요.');
  return [text, required, genre];
}

function summary({audit56: a, retry40, review45}) {
  const chosen = a.previewIds.map(k => a.options[k]);
  if (chosen.some(o => !o || !['pass','review'].includes(o.state)))
    throw Error('R56 후보 상태 불일치');
  const occupied = new Set();
  for (const option of chosen) {
    for (let n = option.n; n <= (option.end ?? option.n); n++) {
      if (occupied.has(n) || !a.rows[n-1] || a.rows[n-1].locked) throw Error('R56 선택 범위 충돌');
      occupied.add(n);
    }
  }
  return {
    sentences: a.rows.length, detected: a.rows.filter(r => r.issues.length).length,
    options: a.options.length, held: a.rows.filter(r => r.stage === 'held').length,
    retryPassed: retry40.extra.filter(r => r.repair && r.ok).length,
    independentlyPassed: review45.rows.filter(r => r.ok).length,
    changed: a.rows.filter(r => r.changed).length, selected: chosen.length,
    review: chosen.filter(o => o.state === 'review').length, document: a.previewCheck.state
  };
}

// Workers are scoped to a batch. Each document gets an exclusive three-way join.
// The third process runs structure47 and pauses precisely at audit48.detect().
// Only then supply the other two results. Native rank48..56 resolve overlaps,
// verify the full document and select previewIds once.
export async function analyzeBatch(requests, {zip = archive, reference = false, trace = false, all = false, timeout = 60000, signal} = {}) {
  const inputs = requests.map(validate);
  signal?.throwIfAborted();
  const bundle = resolve(zip);
  const {dir, resource} = await prepare(bundle, all);
  const workers = [];
  const results = [];
  const stop = () => Promise.all(workers.map(w => w.close()));
  let expired = false;
  const timer = setTimeout(() => { expired = true; void stop(); }, timeout);
  signal?.addEventListener('abort',stop,{once:true});
  try {
    signal?.throwIfAborted();
    const jobs = all ? networkJobs(resource) : [];
    for (let i = 0; i < 3 + jobs.length; i++) workers.push(worker(bundle, resource));
    await Promise.all(workers.map(w => w.ready));
    const [diagnose, generate, rewrite] = workers;
    for (const input of inputs) {
      const args = [...input, trace];
      const start = performance.now();
      const core = Promise.all([
        diagnose.send(['diagnosis', ...args]),
        generate.send(['phrases', ...args]),
        rewrite.send(['structure', ...args, ...(all ? [true] : [])])
      ]).then(async ([diagnosis, phrases, structure]) => {
        if (!Array.isArray(diagnosis.value) || !phrases.value || !Number.isFinite(structure.end) ||
            'value' in structure) throw Error('R56 병렬 처리 단계 불일치');
        const merged = await rewrite.send([diagnosis.value, phrases.value]);
        return {diagnosis, phrases, structure, merged};
      });
      const [{diagnosis, phrases, structure, merged}, ...extra] = await Promise.all([
        core, ...jobs.map(([name, ...config], i) =>
          workers[i+3].send(['net:'+name, ...input, false, ...config]))
      ]);
      const {stages, ...native} = merged.value;
      const integration = all ? await integrate(native, stages, extra, workers, input, merged) : null;
      const overlap = Math.min(diagnosis.end, phrases.end, structure.end) -
        Math.max(diagnosis.start, phrases.start, merged.start);
      const result = {
        ...native, counts: summary(native),
        ms: {diagnosis: (diagnosis.end - diagnosis.start) / 1e6, phrases: (phrases.end - phrases.start) / 1e6,
             structure: (structure.end - merged.start) / 1e6,
             concurrent: Math.max(0, overlap) / 1e6, total: performance.now() - start}
      };
      if (integration) result.integration = integration;
      if (trace) result.trace = {diagnosis: diagnosis.calls, phrases: phrases.calls, structureAndJoin: merged.calls};
      if (reference) {
        const before = performance.now();
        const direct = await rewrite.send(['reference', ...args]);
        result.reference = direct.value;
        result.ms.reference = performance.now() - before;
      }
      results.push(result);
    }
    return results;
  } catch (err) {
    if (expired) throw Error('R56 실행 제한 시간을 초과했습니다.');
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',stop);
    await stop();
    rmSync(dir, {recursive: true, force: true});
  }
}

async function main() {
  const raw = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > 512 * 1024) throw Error('입력 크기 초과');
    raw.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(raw).toString('utf8')); }
  catch { throw Error('표준 입력으로 JSON 요청을 전달해 주세요.'); }
  const [result] = await analyzeBatch([input], {trace: process.argv.includes('--trace'), all: process.argv.includes('--all')});
  const {counts, ms, trace} = result;
  const edits=result.integration?.editor.edits;
  const editor=edits && Object.fromEntries(['spelling','spacing','style'].map(k=>[k,edits.filter(e=>e.edit_type===k).length]));
  console.log(JSON.stringify(process.argv.includes('--full') ? result : {counts, ms, trace, networks:result.integration?.counts,editor}));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
}
