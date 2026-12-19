// The member gateway authenticates, reserves and commits usage. This module
// accepts only document fields and returns a verified response before commit.
import { analyzeBatch } from './r56-platform.mjs';
import { editorResponse } from './r56-local.mjs';
import { validate as validateInput } from './r56-parallel.mjs';
import { validate as validateEditor, reviewPlans, recommendedRewrite } from '../web_starter/static/r56-editor.mjs';

const categories = new Map([['spelling','맞춤법'], ['spacing','띄어쓰기'], ['style','문체']]);
const count = n => Number.isSafeInteger(n) && n >= 0;
const documentText = s => typeof s === 'string' && s.isWellFormed() && !!s.trim();
const invalid = () => new Error('R56 review unavailable');

// Bind every numbered sentence to the next exact occurrence in the source.
// Only the whitespace between sentences can be absent from the audit.
function sentenceRanges(text, rows) {
  const gap = /[^\s\u001c-\u001f\u0085]/u;
  let cursor = 0;
  const ranges = rows.map((row,i) => {
    if (row.n !== i+1 || !documentText(row.text) || typeof row.locked !== 'boolean' ||
        !Array.isArray(row.issues) || !row.issues.every(issue => typeof issue === 'string')) throw invalid();
    const start = text.indexOf(row.text, cursor);
    if (start < 0 || gap.test(text.slice(cursor, start))) throw invalid();
    cursor = start + row.text.length;
    return { start, end:cursor, locked:row.locked };
  });
  if (!ranges.length || gap.test(text.slice(cursor))) throw invalid();
  return ranges;
}

function normalizedEdits(data, text, required, ranges) {
  if (data.original !== text || data.status === 'rolled_back' || !documentText(data.preview) ||
      !Array.isArray(data.edits)) throw invalid();
  // R56 uses Unicode code points. The editor slices strings in UTF-16 units.
  const offsets = [0];
  for (const ch of text) offsets.push(offsets.at(-1) + ch.length);
  const edits = data.edits.map(e => {
    const start = offsets[e.start], end = offsets[e.end];
    const category = categories.get(e.edit_type);
    if (!category || !count(e.start) || !count(e.end) || e.start >= e.end || e.end >= offsets.length ||
        !count(e.n) || !count(e.last) || e.n < 1 || e.n > e.last || e.last > ranges.length ||
        start < ranges[e.n-1].start || start >= ranges[e.n-1].end ||
        end <= ranges[e.last-1].start || end > ranges[e.last-1].end ||
        ranges.slice(e.n-1,e.last).some(r => r.locked) ||
        text.slice(start,end) !== e.original || typeof e.replacement !== 'string' ||
        !e.replacement.isWellFormed()) throw invalid();
    return { n:e.n, last:e.last, start, end, from:e.original, to:e.replacement, category };
  });
  if (required.some(term => text.split(term).length !== data.preview.split(term).length)) throw invalid();
  return edits;
}

// Use the same bounds, meaning decisions and paragraph combinations as the
// browser. Reject any unusable result before committing the reservation.
function validateResponse(data,text,required,ranges) {
  const basic=normalizedEdits(data,text,required,ranges);
  validateEditor(data,basic,text,required);
  for(const choice of data.choices){
    const sentence=ranges[choice.n-1],last=choice.last??choice.n;
    if(!sentence || !ranges[last-1] || ranges.slice(choice.n-1,last).some(r=>r.locked) ||
       text.slice(sentence.start,ranges[last-1].end)!==choice.sentence)throw invalid();
    const start=[...text.slice(0,sentence.start)].length;
    if(choice.start<start || choice.end>start+[...choice.sentence].length)throw invalid();
  }
  reviewPlans(data,basic,required,plan=>normalizedEdits(plan,text,required,ranges));
}

export function memberResponse(input, result) {
  const [text, required] = validateInput(input);
  const { counts, integration, audit56 } = result;
  const { rows, preview, alternative, previewIds, warnings56, generated56, detected56, options } = audit56;
  if (counts.rank56Calls !== 1 || !Array.isArray(rows) || rows.length !== counts.sentences ||
      !documentText(preview) || !documentText(alternative) || !count(generated56) ||
      !Array.isArray(options) || generated56 > options.length ||
      !Array.isArray(previewIds) || !Array.isArray(integration.previewIds) ||
      preview !== integration.preview || previewIds.length !== integration.previewIds.length ||
      new Set(previewIds).size !== previewIds.length ||
      !previewIds.every((id,i) => count(id) && id === integration.previewIds[i] &&
        ['pass','review'].includes(options[id]?.state))) throw invalid();
  for (const numbers of [warnings56, detected56]) {
    if (!Array.isArray(numbers) || !numbers.every(n => count(n) && n >= 1 && n <= rows.length)) throw invalid();
  }
  const ranges = sentenceRanges(text, rows);
  const response = editorResponse(text, result);
  for(const c of response.choices)if(c.rule==='rank56_review'){
    const option=options[c.id];
    if(!count(c.id) || !(previewIds.includes(c.id) || audit56.alternativeIds?.includes(c.id)) ||
       option?.state!=='review' || option.n!==c.n || (option.end??option.n)!==c.last ||
       option.target!==c.replacement)throw invalid();
  }
  validateResponse(response, text, required, ranges);
  // The native previews can include review-only options. Only the separate
  // pass-checked top-level result is applied by the existing member editor.
  response.audit56 = { rows, preview, alternative, previewIds, warnings56, generated56, detected56 };
  response.analysis.rank56Calls = counts.rank56Calls;
  const recommendation=recommendedRewrite(response)?response.rewrite:response;
  response.analysis.changed = new Set(recommendation.edits.flatMap(edit =>
    Array.from({length:edit.last - edit.n + 1}, (_,i) => edit.n + i))).size;
  response.version = '5.0 r56';
  const models = Object.entries(integration.models);
  const { document, checkOnly, skipped } = response.analysis.models;
  if (![document,checkOnly,skipped].every(count) || document+checkOnly+skipped !== models.length ||
      models.length !== integration.counts.networks) throw invalid();
  const invoked = models
    .filter(([,stats]) => count(stats.document) && stats.document > 0)
    .map(([model_id, stats]) => ({model_id, calls:stats.document}));
  if (!invoked.length || invoked.length !== document) throw invalid();
  response.neural_execution = { models_invoked:invoked };
  return response;
}

// In R56 a line without terminal punctuation can include trailing whitespace
// in its span, while the corresponding row omits it. Keep that layout outside
// inference. No words, punctuation, line breaks or interior spaces are changed.
function prepareLayout(text, required, genre) {
  const source = [...text], kept = [];
  let last = -1;
  for (let i = 0; i <= source.length; i++) {
    const ch = source[i];
    if (i === source.length || ch === '\r' || ch === '\n') {
      if (last >= 0 && !/[.!?]/u.test(source[last])) {
        while (kept.at(-1) > last) kept.pop();
      }
      last = -1;
    } else if (!/[\p{White_Space}\u001c-\u001f]/u.test(ch)) last = i;
    if (i < source.length) kept.push(i);
  }
  if (kept.length === source.length) return { input:{text, required, genre} };

  const cleaned = kept.map(i => source[i]).join('');
  // Map every occurrence of a protected term, including a multi-line term.
  const offsets = new Map([[0,0]]);
  let pos = 0, n = 0;
  source.forEach((ch,i) => {
    if (kept[n] === i) n++;
    offsets.set(pos += ch.length, n);
  });
  const chars = [...cleaned], terms = new Set();
  for (const term of required) {
    for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term,at+1)) {
      terms.add(chars.slice(offsets.get(at),offsets.get(at+term.length)).join(''));
    }
  }
  return { input:{text:cleaned, required:[...terms], genre}, source, kept };
}

function restoreLayout(response, {source, kept}, text, required) {
  const ranges = sentenceRanges(text, response.audit56.rows);
  const rebase = edit => ({ ...edit, start:kept[edit.start], end:kept[edit.end-1]+1 });
  const choices = response.choices.map(rebase);
  function rebuild(result) {
    const edits = result.edits.map(rebase);
    let cursor = 0, preview = '';
    for (const edit of edits) {
      preview += source.slice(cursor,edit.start).join('') + edit.replacement;
      cursor = edit.end;
    }
    preview += source.slice(cursor).join('');
    return { ...result, edits, preview };
  }
  // The native audit remains the engine's own output. Only the editor payload
  // uses the original offsets, and is independently rechecked before charge.
  const restored={ ...rebuild(response), original:text, choices,
    rewrite:response.rewrite && rebuild(response.rewrite) };
  if(response.rewrite?.alternatives)restored.rewrite.alternatives=response.rewrite.alternatives.map(rebuild);
  validateResponse(restored,text,required,ranges);
  return restored;
}

export async function runMemberReview(payload, signal, pool) {
  try {
    signal?.throwIfAborted();
    if (Object.keys(payload).some(key => !['text','genre','required'].includes(key))) throw invalid();
    const [text, terms, genre] = validateInput(payload);
    const layout = prepareLayout(text, terms, genre);
    const { input } = layout;
    const results = pool ? await pool.run(input,signal) : await analyzeBatch([input], { all:true, timeout:40000, signal });
    signal?.throwIfAborted();
    if (results.length !== 1) throw invalid();
    const response = memberResponse(input, results[0]);
    return layout.kept ? restoreLayout(response, layout, text, terms) : response;
  } catch {
    // Engine exceptions and cancellation reasons can contain document data.
    if (signal?.aborted) throw new DOMException('R56 review aborted', 'AbortError');
    throw invalid();
  }
}
