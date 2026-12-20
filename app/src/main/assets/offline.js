/* Offline mode for the Android app: no internet, no account, no key.
   Sheets are read on the phone by omr.js (OpenCV); the printed model letter and the
   handwritten student number are read by the phone's built-in text recognizer. */
(function(){
  if(!window.AndroidBridge) return;
  const B = window.AndroidBridge;

  // ---- OpenCV readiness ----
  let cvReady = null;
  function waitCv(){
    if(cvReady) return cvReady;
    cvReady = new Promise(async (res, rej) => {
      const t0 = Date.now();
      while(Date.now() - t0 < 60000){
        try {
          if(window.cv instanceof Promise) window.cv = await window.cv;
          if(window.cv && window.cv.Mat){ res(); return; }
        } catch(e){}
        await new Promise(r => setTimeout(r, 150));
      }
      rej(new Error('The sheet reader did not start.'));
    });
    return cvReady;
  }
  window.offlineReady = waitCv;

  // ---- text recognition bridge (printed model letter, handwritten number) ----
  const waiting = {};
  window.__ocrDone = (id, json) => { const w = waiting[id]; delete waiting[id]; if(w) w(json); };
  function ocr(canvas){
    return new Promise(res => {
      if(!B.ocr){ res(null); return; }
      const id = Math.random().toString(36).slice(2);
      const t = setTimeout(() => { delete waiting[id]; res(null); }, 8000);
      waiting[id] = j => { clearTimeout(t); try { res(JSON.parse(j)); } catch(e){ res(null); } };
      B.ocr(id, canvas.toDataURL('image/jpeg', .9).split(',')[1]);
    });
  }
  function readHeader(lines){
    let model = null, number = null;
    if(!lines) return {model, number};
    for(const ln of lines){
      const text = String(ln.text || '');
      if(/[,،]/.test(text) && /C/.test(text)) continue; // the "(A,B,C,D)" instruction line
      for(const el of (ln.elements || [])){
        const t = String(el.text || '').trim().replace(/[^A-Za-z0-9]/g, '');
        if(!model && /^[AB]$/.test(t)) model = t;
      }
      const digits = text.replace(/[Oo]/g, '0').replace(/[lI|]/g, '1').match(/\d{5,12}/g);
      if(digits){ for(const d of digits){ if(!/^20\d\d20\d\d$/.test(d) && (!number || d.length > number.length)) number = d; } }
    }
    return {model, number};
  }

  // all recognised words with their positions (in the straightened table's pixels)
  async function ocrWords(canvas){
    const lines = await ocr(canvas);
    const out = [];
    for(const ln of (lines || [])) for(const el of (ln.elements || [])){
      if(!el.box) continue;
      const [l, tp, rt, bt] = el.box; out.push({text:String(el.text || ''), x:(l + rt) / 2, y:(tp + bt) / 2, l, r:rt});
    }
    return out;
  }
  // printed question numbers sit in the right-hand column; give every row its real number
  function numberRows(r, words){
    const W = r.clean.width, xMin = r.numCol[0] * W - 10;
    const rows = r.rows, n = rows.length, found = new Array(n).fill(null);
    for(const w of words){
      if(w.x < xMin) continue;
      const m = w.text.replace(/[Oo]/g, '0').replace(/[lI|]/g, '1').match(/^\d{1,3}$/); if(!m) continue;
      const v = +m[0]; if(v < 1 || v > 200) continue;
      for(let i = 0; i < n; i++){ const top = i ? rows[i - 1].y1 - 4 : 0; if(w.y > top && w.y <= rows[i].y1 + 4){ if(found[i] === null) found[i] = v; break; } }
    }
    // keep only numbers that agree with their neighbours (ignore stray reads)
    const ok = found.map((v, i) => {
      if(v === null) return null;
      let agree = 0;
      for(let j = 0; j < n; j++) if(j !== i && found[j] !== null && found[j] - v === j - i) agree++;
      return agree > 0 || found.filter(x => x !== null).length === 1 ? v : null;
    });
    const known = ok.map((v, i) => v === null ? null : i).filter(i => i !== null);
    if(!known.length) return {q:rows.map((x, i) => i + 1), absolute:false, gaps:false};
    const q = rows.map((x, i) => {
      if(ok[i] !== null) return ok[i];
      let b = null; for(const k of known) if(k < i) b = k;
      if(b !== null) return ok[b] + (i - b);
      const a = known.find(k => k > i); return ok[a] - (a - i);
    });
    return {q, absolute:true, gaps:known.length < 2};
  }
  const toks = s => (String(s || '').match(/[A-Za-z]{2,}|\d+/g) || []).map(x => x.toLowerCase());
  // which model's questions match the printed numbers and Latin words on each row
  function modelFromContent(r, words, qs){
    const keys = window.__keys; if(!keys || !keys.A || !keys.B) return {model:null};
    const rows = r.rows, sc = {A:0, B:0};
    rows.forEach((row, i) => {
      const top = i ? rows[i - 1].y1 : 0;
      const got = new Set(words.filter(w => w.y > top && w.y <= row.y1).flatMap(w => toks(w.text)));
      for(const m of ['A', 'B']){
        const k = keys[m][qs[i] - 1]; if(!k) continue;
        const exp = new Set(toks((k.s || '') + ' ' + (k.o || []).join(' ')));
        for(const e of exp) if(got.has(e)) sc[m]++;
      }
    });
    const best = sc.A >= sc.B ? 'A' : 'B', other = best === 'A' ? 'B' : 'A';
    return {model:sc[best] >= 4 && sc[best] >= sc[other] * 1.4 ? best : null, sc};
  }

  async function blobToCanvas(blob){
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0); return c;
  }
  function small(canvas, maxW, q){
    const k = Math.min(1, maxW / canvas.width);
    const c = document.createElement('canvas'); c.width = Math.round(canvas.width * k); c.height = Math.round(canvas.height * k);
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q);
  }

  // Same result shape as the online reader, so the rest of the app is unchanged.
  window.offlineRead = async (blob) => {
    await waitCv();
    const canvas = await blobToCanvas(blob);
    if(window.__sheetType === 'bubble'){
      const b = window.OMR.bubble(canvas);
      if(!b.ok) return {is_exam_page:false, reason:b.reason};
      const n = Math.min(window.__nQ || 30, b.rows.length);
      const notes = {multiple:'More than one circle shaded', unclear:'Faint or partly shaded circle'};
      return {is_exam_page:true, has_header:true, model:b.model, name:null, student_number:b.number,
        nameImg:b.nameStrip.toDataURL('image/jpeg', .7), previewUrl:small(b.preview, 760, .75),
        questions:b.rows.slice(0, n).map((x, i) => ({q:i + 1, answer:x.answer, status:x.status, marked:x.marked, note:notes[x.status] || ''})),
        issues:[b.okOrient ? '' : 'Sheet orientation unsure — check the answers.', b.modelStatus === 'multiple' ? 'Both models shaded.' : '',
          b.rows.slice(n).some(x => x.status !== 'blank') ? 'There are marks after the last question.' : ''].filter(Boolean).join(' ')};
    }
    const r = window.OMR.analyze(canvas);
    if(!r || !r.ok) return {is_exam_page:false, reason:(r && r.reason) || 'No answer table found.'};
    const hasHeader = r.aboveInk > 0.06;
    // Read the printed text of the table (numbers and Latin words) to number the rows
    // and to tell model A from model B by their content.
    const words = await ocrWords(r.clean);
    const numbering = numberRows(r, words);
    const byContent = modelFromContent(r, words, numbering.q);
    let model = null, number = null, nameImg = null;
    if(hasHeader && r.header){
      const h = await ocr(r.header);
      ({model, number} = readHeader(h));
      nameImg = small(r.header, 900, .7);
    }
    const issues = [];
    if(byContent.model){
      if(model && model !== byContent.model) issues.push(`The header looked like model ${model}, but the questions match model ${byContent.model}; using ${byContent.model}.`);
      model = byContent.model;
    }
    if(numbering.gaps) issues.push('Some question numbers on this page could not be read; check the numbering.');
    return {
      is_exam_page:true, has_header:hasHeader, model, name:null, student_number:number,
      relative:!numbering.absolute, nameImg, previewUrl:small(r.preview, 700, .75),
      questions:r.rows.map((x, i) => ({q:numbering.q[i], answer:x.answer, status:x.status, marked:x.marked,
        note:x.status === 'multiple' ? 'More than one box has ink' : x.status === 'unclear' ? 'Faint mark' : ''})),
      issues:issues.join(' ')
    };
  };

  // ---- results file and clipboard ----
  const ls = (() => { try { localStorage.setItem('_t', '1'); return localStorage; } catch(e){ const m = {}; return {getItem:k => m[k] ?? null, setItem:(k, v) => { m[k] = String(v); }, removeItem:k => { delete m[k]; }}; } })();
  const db = {
    collection(path){
      const idxKey = 'mcq|' + path + '|index';
      const idx = () => JSON.parse(ls.getItem(idxKey) || '[]');
      return {
        async get(){ return {docs: idx().map(id => { const v = JSON.parse(ls.getItem('mcq|' + path + '|' + id) || 'null'); return {id, exists: v !== null, data: () => v}; }).filter(d => d.exists), metadata:{fromCache:false}}; },
        doc(id){
          return {
            async set(v){ ls.setItem('mcq|' + path + '|' + id, JSON.stringify(v)); const i = idx(); if(!i.includes(id)){ i.push(id); ls.setItem(idxKey, JSON.stringify(i)); } },
            async delete(){ ls.removeItem('mcq|' + path + '|' + id); ls.setItem(idxKey, JSON.stringify(idx().filter(x => x !== id))); }
          };
        }
      };
    }
  };
  const user = {id: async () => 'phone', isOwner: async () => true};
  const downloads = {save: async ({filename, data}) => { const r = B.saveFile(filename, String(data)); if(r.startsWith('error:')) throw {code:'failed', message:r.slice(6)}; return r; }};
  const services = {db, user, downloads};
  window.claude = {use: async n => services[n] || null};
  try { Object.defineProperty(navigator, 'clipboard', {value:{writeText: async t => B.copy(String(t))}, configurable:true}); } catch(e){}
})();
