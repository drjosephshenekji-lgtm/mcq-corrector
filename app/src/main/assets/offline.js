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
    let model = null, number = null, nameImg = null;
    if(hasHeader && r.header){
      const h = await ocr(r.header);
      ({model, number} = readHeader(h));
      nameImg = small(r.header, 900, .7);
    }
    const issues = [];
    const unsure = r.rows.filter(x => x.status !== 'ok' && x.status !== 'blank').length;
    return {
      is_exam_page:true, has_header:hasHeader, model, name:null, student_number:number,
      relative:true, nameImg, previewUrl:small(r.preview, 700, .75),
      questions:r.rows.map((x, i) => ({q:i + 1, answer:x.answer, status:x.status, marked:x.marked,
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
