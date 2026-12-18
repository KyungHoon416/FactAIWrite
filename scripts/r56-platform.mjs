// Service adapter for the unmodified R56 module. Tested on Node 24 (registerHooks).
// The only substitutions are the two platform-specific process launches.
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync as execFile, spawn as spawnChild } from 'node:child_process';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createInterface } from 'node:readline';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';

const original = new URL('./r56-parallel.mjs', import.meta.url);
const service = new URL('?service', original);
const venv = fileURLToPath(new URL(process.platform === 'win32'
  ? '../.venv/Scripts/python.exe' : '../.venv/bin/python', import.meta.url));
const python = process.env.R56_PYTHON || (existsSync(venv) ? venv : process.platform === 'win32' ? 'python' : 'python3');
const system = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP };
const meter = new AsyncLocalStorage();

// Node readline treats Unicode paragraph and line separators as physical
// record delimiters. They are valid string data inside the JSON we exchange.
// Escape them only on the pipe, so JSON.parse restores the original text and
// all code-point offsets. The UTF-8 decoder also handles split multibyte input.
export function jsonLines(stream) {
  const lines = new Transform({
    decodeStrings: false,
    transform(chunk, encoding, done) {
      done(null, chunk.replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029'));
    }
  });
  return stream.setEncoding('utf8').pipe(lines);
}

// Resolve only this caller's named imports. Other consumers of child_process,
// including the API server, always keep the native bindings.
function intercept(callers) {
  return registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'node:child_process' && callers.includes(context.parentURL)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return next(specifier, context);
    }
  });
}

let engine;
function loadEngine() {
  if (!engine) {
    const hook = intercept([service.href]);
    engine = import(service.href).finally(() => hook.deregister());
  }
  return engine;
}

// Optional preload for the original local test suites only.
// R56_PLATFORM_QA=1 NODE_OPTIONS=--import=./scripts/r56-platform.mjs node --test ...
const qa = process.env.R56_PLATFORM_QA === '1';
if (qa) {
  intercept([original.href, new URL('../qa/r56-parallel.test.mjs', import.meta.url).href]);
}

// R56 checks the ZIP digest before requesting its tensor / dictionary assets.
// The verification fixtures are read only by the original QA test suite.
const zipIO = String.raw`
import fnmatch,sys,zipfile
mode,path,*args=sys.argv[1:]
with zipfile.ZipFile(path) as z:
    if mode=='-p' and args[0] in ('HWT_WORK_HANDOFF/verification/samples.json','HWT_WORK_HANDOFF/verification/results56.json'):
        sys.stdout.buffer.write(z.read(args[0]))
    elif mode=='-q' and args[-2]=='-d':
        for name in z.namelist():
            if (name.startswith('HWT_WORK_HANDOFF/hwt_engine_v50/')
                    and name.endswith(('.json','.pt'))
                    and any(fnmatch.fnmatchcase(name,p) for p in args[:-2])):
                z.extract(name,args[-1])
    else:
        raise ValueError('Unsupported ZIP operation')
`;

export function execFileSync(file, args, ...options) {
  if (file !== 'unzip') return execFile(file, args, ...options);
  if (args[0] !== '-q' && !qa) throw Error('R56 실행용 압축 해제만 지원합니다.');
  const extract = params => execFile(python, ['-I','-B','-X','utf8','-c',zipIO,...params], {
    env: system, windowsHide: true, timeout: 15000, stdio: ['ignore','pipe','pipe']
  });
  const slot = meter.getStore()?.slot;
  return slot ? slot.prepare(args,extract) : extract(args);
}

// Python 3.12+ can count function entries on a single code object. This also
// observes the ranker's scoped function copy without changing its bytecode,
// globals, or return value. Only fixed markers travel on the diagnostic pipe.
const bootstrap = String.raw`
import json,os,sys,types
if hasattr(sys,'monitoring'):
    monitor=sys.monitoring
    monitor.use_tool_id(3,'R56 request')
    targets={'audit48.py':{'rank56'}}
    if os.environ.pop('R56_COUNT_STAGES','')=='1':
        targets['audit48.py'].add('generate')
        targets['signals14.py']={'margin'}
    def entered(code,offset):
        os.write(2,('R56_CALL '+code.co_name+'\n').encode('ascii'))
    def attach(event,args):
        if event!='exec':
            return
        names=targets.get(os.path.basename(args[0].co_filename))
        if not names:
            return
        for code in args[0].co_consts:
            if isinstance(code,types.CodeType) and code.co_name in names:
                monitor.set_local_events(3,code,monitor.events.PY_START)
                os.write(2,('R56_MONITOR '+code.co_name+'\n').encode('ascii'))
    monitor.register_callback(3,monitor.events.PY_START,entered)
    sys.addaudithook(attach)
exec(json.loads(sys.stdin.readline()),{'__name__':'__main__'})
`;

export function spawn(file, args, options) {
  if (args?.length !== 8 || args[4] !== '-c' || !args[5].includes('from clre import audit48 as engine')) {
    return spawnChild(file, args, options);
  }
  const stats = meter.getStore();
  const start = (cwd,worker) => startWorker(args,options,cwd,worker,stats?.trace);
  if (stats?.slot) return stats.slot.acquire(stats,args,start);
  const worker = stats && { monitored:new Set(), calls:{} };
  if (stats) stats.workers.push(worker);
  return start(options.cwd,worker);
}

function startWorker(args,options,cwd,worker,trace) {
  const child = spawnChild(python, [...args.slice(0,5), bootstrap, args[6], cwd], {
    ...options, cwd, windowsHide: true, env: { ...system, ...options.env,
      ...(trace ? {R56_COUNT_STAGES:'1'} : {}) }
  });
  child.stdout = jsonLines(child.stdout);
  if (worker) {
    createInterface({input:child.stderr, crlfDelay:Infinity}).on('line', line => {
      const match = /^R56_(MONITOR|CALL) (rank56|generate|margin)$/.exec(line);
      if (!match) return;
      const [,event,name] = match;
      if (event === 'MONITOR') worker.monitored.add(name);
      else {
        const key = (name === 'margin' ? 'signals14.' : 'audit48.') + name;
        worker.calls[key] = (worker.calls[key] || 0) + 1;
      }
    });
  }
  // The unmodified bridge is too long for Windows argv. Its first line is
  // queued before exposing the pipe to the engine's request writer.
  child.stdin.write(JSON.stringify(args[5]) + '\n');
  return child;
}

export async function analyzeBatch(requests, options = {}) {
  const { analyzeBatch: run } = await loadEngine();
  const stats = { workers:[], trace:!!options.trace, slot:options.slot };
  const results = await meter.run(stats, () => run(requests, options));
  // The service submits exactly one document. Never attribute a batch or an
  // extra serial reference pass to a single document.
  if (results.length === 1 && !options.reference) {
    const {workers} = stats;
    if (workers.length < 3 || workers.some(w => !w.monitored.has('rank56')))
      throw Error('R56 호출 계측에는 Python 3.12 이상이 필요합니다.');
    const calls = workers.reduce((n,w) => n + (w.calls['audit48.rank56'] || 0), 0);
    if (calls !== 1) throw Error('R56 호출 횟수가 올바르지 않습니다.');
    results[0].counts.rank56Calls = calls;
    if (stats.trace) {
      // Preserve the native cProfile data. Its filename filter only recognizes
      // POSIX paths. This separate measurement observes actual worker entries.
      const [diagnosis, phrases, structureAndJoin] = workers;
      if (!diagnosis.monitored.has('margin') || !phrases.monitored.has('generate')
          || !structureAndJoin.monitored.has('generate')) throw Error('R56 단계별 계측 실패');
      results[0].observedTrace = {
        diagnosis:diagnosis.calls, phrases:phrases.calls, structureAndJoin:structureAndJoin.calls
      };
    }
  }
  return results;
}
