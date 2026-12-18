// Local member server only. The original analyzeBatch still owns validation,
// the ZIP digest, the seven job assignments, the join and the final decision.
// A slot owns a complete set of workers. A lease covers exactly one document.
import { EventEmitter } from 'node:events';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { analyzeBatch } from './r56-platform.mjs';

const unavailable = () => Error('R56 worker unavailable');

// Both locations are private directories under the same local temp root.
// Only the authenticated ZIP's extracted model assets are linked here.
function linkAssets(source, target) {
  mkdirSync(target, {recursive:true});
  for (const entry of readdirSync(source, {withFileTypes:true})) {
    const from = join(source,entry.name), to = join(target,entry.name);
    if (entry.isDirectory()) linkAssets(from,to);
    else if (entry.isFile() && /\.(json|pt)$/.test(entry.name)) linkSync(from,to);
    else throw unavailable();
  }
}

// The upstream worker expects a fresh pipe and a close event for every batch.
// Keep its actual subprocess private. Never queue a second user on these pipes.
// The native bridge deletes job data and clears input caches between messages.
function lease(proc, reused) {
  const handle = new EventEmitter();
  const child = proc.child;
  handle.exitCode = null;
  handle.stdin = new Writable({
    write(chunk, encoding, callback) { child.stdin.write(chunk,callback); }
  });
  handle.stdout = new PassThrough();
  handle.stderr = new PassThrough(); // raw diagnostics stay in the platform adapter
  handle.kill = () => {
    if (handle.exitCode !== null) return;
    handle.exitCode = 0;
    child.stdout.unpipe(handle.stdout);
    child.off('close',handle.kill);
    handle.stdin.destroy();
    handle.stdout.end();
    handle.stderr.end();
    handle.emit('close',0);
  };
  child.once('close',handle.kill);
  if (reused) handle.stdout.write('"ready"\n');
  child.stdout.pipe(handle.stdout);
  return handle;
}

class Slot {
  workers = [];
  busy = false;
  closed = false;
  stop = new AbortController();

  get ready() {
    return this.workers.length===7 && this.workers.every(({child})=>
      child.exitCode===null && !child.killed && !child.stdin.destroyed);
  }

  prepare(args, extract) {
    if (this.closed || args[0] !== '-q' || args.at(-2) !== '-d') throw unavailable();
    const target = args.at(-1);
    if (!this.assets) {
      this.assets = mkdtempSync(join(tmpdir(),'factai-r56-pool-'));
      this.zip = args[1];
      extract([...args.slice(0,-1),this.assets]);
    }
    if (this.zip !== args[1]) throw unavailable();
    this.target = target;
    linkAssets(this.assets,target);
  }

  acquire(stats, args, start) {
    const index = stats.workers.length;
    if (this.closed || !this.assets || args[6] !== this.zip) throw unavailable();
    const path = relative(this.target,args[7]);
    if (path.startsWith('..')) throw unavailable();
    let proc = this.workers[index];
    const reused = !!proc;
    if (!proc) {
      const counter = {monitored:new Set(),calls:{}};
      const child = start(join(this.assets,path),counter);
      child.on('error',()=>{});
      child.stdin.on('error',()=>{});
      const done = new Promise(resolve=>child.once('close',resolve));
      proc = {child,counter,done};
      this.workers.push(proc);
    }
    if (proc.child.exitCode !== null || proc.child.killed || proc.child.stdin.destroyed)
      throw unavailable();
    proc.counter.calls = {};
    stats.workers.push(proc.counter);
    return lease(proc,reused);
  }

  async dispose() {
    const workers = this.workers.splice(0);
    const assets = this.assets;
    this.assets = undefined;
    for (const {child} of workers) if (child.exitCode === null) child.kill();
    await Promise.all(workers.map(w=>w.done));
    if (assets) rmSync(assets,{recursive:true,force:true,maxRetries:3});
  }

  async execute(input, caller) {
    const signal = caller ? AbortSignal.any([caller,this.stop.signal]) : this.stop.signal;
    try {
      signal.throwIfAborted();
      if (this.workers.length && !this.ready) await this.dispose();
      const results = await analyzeBatch([input],{all:true,timeout:40000,signal,slot:this});
      signal.throwIfAborted();
      if (this.closed || !this.ready || results.length !== 1) throw unavailable();
      return results;
    } catch (error) {
      // An aborted or partially read exchange is never reused. Do not retry
      // a document or release this slot until all of its children have exited.
      await this.dispose();
      throw error;
    }
  }

  // Preparation has no customer data and cannot spend a review. A failed
  // preparation is not retried in a loop, and no customer job is replayed.
  prime() {
    const sample = {text:'오늘은 맑은 날입니다. 안내문을 확인했습니다.',genre:'general',required:[]};
    this.warming = true;
    this.preparing = this.execute(sample).then(()=>true,()=>false).finally(()=>{this.warming=false;});
  }

  async run(input,signal) {
    if (this.busy || this.closed) throw unavailable();
    this.busy = true;
    try {
      await this.preparing;
      signal?.throwIfAborted();
      if (this.closed) throw unavailable();
      return await this.execute(input,signal);
    } finally {
      this.busy = false;
      if (!this.closed && !this.ready) this.prime();
    }
  }

  async close() {
    this.closed = true;
    this.stop.abort();
    await Promise.allSettled([this.preparing,this.finished]);
    await this.dispose();
  }
}

export async function openMemberPool() {
  const slots = [new Slot(),new Slot()];
  const close = () => Promise.all(slots.map(slot=>slot.close()));
  for (const slot of slots) slot.prime();
  if (!(await Promise.all(slots.map(slot=>slot.preparing))).every(Boolean)) {
    await close();
    throw unavailable();
  }
  return {
    close,
    async run(input,signal) {
      signal?.throwIfAborted();
      const free = slots.filter(s=>!s.busy && !s.closed);
      const slot = free.find(s=>!s.warming && s.ready) || free[0];
      if (!slot) throw unavailable();
      const request = slot.run(input,signal);
      // Retain only a completion signal for shutdown, never the response.
      slot.finished = request.then(()=>{},()=>{});
      return request;
    }
  };
}
