// Read files locally only after sign-in. Review has a separate consent step.
(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const picker = byId('upload'), button = byId('pick'), note = byId('file-status');
  const source = byId('source');
  const MiB = 1024 * 1024;
  class ImportError extends Error {}
  class ImportLimitError extends ImportError {}
  function check(condition, message) {
    if (!condition) throw new ImportError(message);
  }
  function withinLimit(text) {
    const limit = window.HWTEditor.characterLimit;
    if (text.length > 2*limit || Array.from(text).length > limit) {
      throw new ImportLimitError('최대 '+limit.toLocaleString('ko-KR')+'자까지 교정할 수 있습니다. 문서를 나누어 다시 열어 주세요.');
    }
    return text;
  }
  function readText(bytes) {
    const enc = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    try { return new TextDecoder(enc, {fatal:true}).decode(bytes); }
    catch {
      try { return new TextDecoder('euc-kr', {fatal:true}).decode(bytes); }
      catch { throw new ImportError('문자 인코딩을 확인해 주세요. UTF-8로 저장한 파일을 권장합니다.'); }
    }
  }

  // Inspect the ZIP central directory, including archives with data descriptors.
  // Never decompress other parts (images, attachments, macros) or trust a ZIP size alone.
  async function documentXML(bytes) {
    const v = new DataView(bytes.buffer), u32 = n => v.getUint32(n,true), u16 = n => v.getUint16(n,true);
    const invalid = 'DOCX 형식을 확인해 주세요. 암호를 해제한 Word 문서만 열 수 있습니다.';
    for (let end = bytes.length - 22; end >= Math.max(0,bytes.length-65557); end--) {
      if (u32(end) !== 0x06054b50 || end + 22 + u16(end+20) !== bytes.length) continue;
      let pos = u32(end+16);
      for (let i = 0; i < u16(end+10); i++) {
        check(pos+46 <= end && u32(pos) === 0x02014b50, invalid);
        const nameLen = u16(pos+28);
        const name = new TextDecoder().decode(bytes.subarray(pos+46,pos+46+nameLen));
        if (name === 'word/document.xml') {
          const at = u32(pos+42), size = u32(pos+24), method = u16(pos+10);
          check(at+30 <= pos && u32(at) === 0x04034b50 && !(u16(pos+8)&1), invalid);
          const start = at+30+u16(at+26)+u16(at+28), stop = start+u32(pos+20);
          check(stop <= pos && (method === 8 || method === 0), invalid);
          if (size > 8*MiB) throw new ImportLimitError('문서 구조가 너무 큽니다. TXT로 저장해서 열어 주세요.');
          const body = new Blob([bytes.subarray(start,stop)]);
          let stream = body.stream();
          if (method === 8) {
            let inflater;
            try { inflater = new DecompressionStream('deflate-raw'); }
            catch { throw new ImportError('이 브라우저에서는 DOCX 압축을 풀 수 없습니다. 브라우저를 업데이트해 주세요.'); }
            stream = stream.pipeThrough(inflater);
          }
          const reader = stream.getReader(), output = new Uint8Array(size);
          let used = 0;
          while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            if (used+value.length > size) { await reader.cancel(); throw new ImportError(invalid); }
            output.set(value,used); used += value.length;
          }
          check(used === size, invalid);
          return new TextDecoder('utf-8',{fatal:true}).decode(output);
        }
        pos += 46+nameLen+u16(pos+30)+u16(pos+32);
      }
      break;
    }
    throw new ImportError(invalid);
  }

  async function readDocx(bytes) {
    const xml = await documentXML(bytes);
    check(!/<!DOCTYPE|<!ENTITY/i.test(xml), '지원하지 않는 DOCX 형식입니다.');
    const doc = new DOMParser().parseFromString(xml,'application/xml');
    const ns = doc.documentElement.namespaceURI;
    check(doc.documentElement.localName === 'document' && ns, 'DOCX 본문을 읽지 못했습니다.');
    const parts = [];
    for (const el of doc.getElementsByTagNameNS(ns,'*')) {
      if (el.localName === 'p' && parts.length) parts.push('\n');
      else if (el.localName === 't') parts.push(el.textContent);
      else if (el.localName === 'tab') parts.push('\t');
      else if (['br','cr'].includes(el.localName)) parts.push('\n');
    }
    return parts.join('');
  }

  // PDF line endings often mark a soft visual wrap. Join only aligned lines
  // in a prose column; retain paragraph gaps, headers, bullets and page breaks.
  function pageText(items) {
    const lines = [];
    let line;
    for (const t of items) {
      if (typeof t.str !== 'string') continue;
      if (t.str.trim() && !line) {
        line = {x:t.transform[4], y:t.transform[5], h:t.height, text:'', right:0};
      }
      if (line) {
        line.text += t.str;
        line.right = Math.max(line.right,t.transform[4]+t.width);
      }
      if (t.hasEOL && line) { lines.push(line); line=null; }
    }
    if (line) lines.push(line);
    let right=0, out='';
    for (const l of lines) right=Math.max(right,l.right);
    for (const [i,l] of lines.entries()) {
      const prev=lines[i-1];
      if (prev) {
        const gap=prev.y-l.y, h=Math.max(l.h,prev.h,1);
        const wrap=gap>0 && gap<=2*h && Math.abs(prev.x-l.x)<h &&
          right-prev.right<6*h && !/^\s*(?:[•▪●◦-]|\d+[.)]\s)/u.test(l.text);
        out+=gap>2*h?'\n\n':wrap?' ':'\n';
      }
      out+=l.text.trim();
    }
    return out;
  }

  async function readPDF(bytes) {
    const pdf = await import('./pdf/pdf.min.mjs');
    pdf.GlobalWorkerOptions.workerSrc = '/pdf/pdf.worker.min.mjs';
    const task = pdf.getDocument({data:bytes, isEvalSupported:false, useWasm:false, disableFontFace:true});
    const pages = [];
    let skipped = 0;
    try {
      const doc = await task.promise;
      if (doc.numPages > 200) throw new ImportLimitError('200페이지 이하로 나눠서 열어 주세요.');
      for (let i=1; i <= doc.numPages; i++) {
        note.textContent = 'PDF 읽는 중 · '+i+' / '+doc.numPages+'쪽';
        const page = await doc.getPage(i);
        const {items} = await page.getTextContent();
        const text = pageText(items);
        if (text) pages.push(text); else skipped++;
        page.cleanup();
        withinLimit(pages.join('\n\n'));
      }
      check(pages.length, '텍스트를 찾지 못했습니다. 스캔 PDF는 문자 인식 후 열어 주세요.');
      if (skipped) check(confirm('글자가 없는 '+skipped+'쪽을 제외하고 불러올까요?'), '파일 열기를 취소했습니다.');
      return pages.join('\n\n');
    } catch (err) {
      if (err.name === 'PasswordException') throw new ImportError('PDF 암호를 해제하고 다시 열어 주세요.');
      throw err;
    } finally { await task.destroy(); }
  }

  button.addEventListener('click', () => {
    if (window.HWTPortal?.requireReviewLogin()) picker.click();
  });
  button.setAttribute('aria-describedby','file-note file-privacy');
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file || button.disabled || picker.disabled || !window.HWTPortal?.canReview()) return;
    const original = source.value, uid = window.HWTAuth?.user?.uid;
    button.disabled = true;
    note.textContent = '파일을 읽는 중입니다…';
    try {
      const ext = file.name.split('.').pop().toLowerCase();
      check(['txt','pdf','docx'].includes(ext), 'TXT, DOCX, PDF 파일만 열 수 있습니다.');
      if (file.size > 10*MiB) throw new ImportLimitError('10MB 이하의 파일을 선택해 주세요.');
      check(file.size > 0, '빈 파일입니다.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const raw = ext === 'txt' ? readText(bytes) : ext === 'pdf' ? await readPDF(bytes) : await readDocx(bytes);
      const text = withinLimit(raw.replace(/\r\n?/g,'\n'));
      check(text.trim() && !/[\x00-\x08\x0e-\x1f]/.test(text), '읽을 수 있는 본문이 없습니다.');
      check(window.HWTPortal?.canReview() && original === source.value && uid === window.HWTAuth?.user?.uid,
        '파일을 읽는 동안 문서나 계정이 바뀌었습니다. 다시 열어 주세요.');
      if (original && original !== text && !confirm('현재 원문과 편집 결과를 파일의 본문으로 바꿀까요?')) {
        note.textContent = '기존 원문을 유지했습니다.';
        return;
      }
      source.value = text;
      source.dispatchEvent(new Event('input',{bubbles:true}));
      note.textContent = ext.toUpperCase()+' · '+Array.from(text).length.toLocaleString('ko-KR')+'자 불러옴. 분석 전에 내용을 확인해 주세요.';
      source.focus();
    } catch (err) {
      if (err instanceof ImportLimitError) {
        note.textContent = '';
        window.alert(err.message);
      } else {
        note.textContent = err instanceof ImportError ? err.message : '파일을 열 수 없습니다. 파일 형식과 손상 여부를 확인해 주세요.';
      }
    } finally { button.disabled = false; }
  });
})();
