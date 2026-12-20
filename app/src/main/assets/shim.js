/* Stand-ins for the claude.ai page services when running inside the Android app. */
(function(){
  if(!window.AndroidBridge) return;
  const B = window.AndroidBridge;
  const waiting = {};
  window.__askDone = (id, status, body) => { const w = waiting[id]; delete waiting[id]; if(w) w(status, body); };
  const toB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
  const MODELS = {complex:'claude-opus-5-5', default:'claude-sonnet-5-5'};
  async function ask(prompt, opts){
    if(!B.hasKey()) throw {code:'no_key', message:'Add your Anthropic API key in Setup first.'};
    const img = opts && opts.images && opts.images[0] ? await toB64(opts.images[0]) : '';
    const id = Math.random().toString(36).slice(2);
    const [status, body] = await new Promise(r => { waiting[id] = (s, b) => r([s, b]); B.ask(id, String(prompt), img, MODELS[opts && opts.modelTier] || MODELS.complex); });
    if(status === -1) throw {code:'no_key', message:'Add your Anthropic API key in Setup first.'};
    if(status === 0) throw {code:'network', message:'No internet connection (' + body + ')'};
    if(status === 401 || status === 403) throw {code:'bad_key', message:'The API key was refused. Check it in Setup.'};
    if(status === 429 || status === 529 || status === 503) throw {code:'rate_limited', message:'Service busy, retrying'};
    let j; try { j = JSON.parse(body); } catch(e){ throw {code:'bad_reply', message:'Unexpected reply (' + status + ')'}; }
    if(status !== 200) throw {code:'api_error', message:(j.error && j.error.message) || ('Error ' + status)};
    return (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  }
  const sample = async (prompt, opts) => ({text: await ask(prompt, opts), truncated:false});
  sample.json = async (prompt, opts) => {
    const t = await ask(prompt, opts);
    const m = t.match(/\{[\s\S]*\}/);
    if(!m) throw {code:'bad_reply', message:'The reply had no result in it.'};
    return JSON.parse(m[0]);
  };
  sample.limits = async () => ({images:true});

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
  const services = {sample, db, user, downloads};
  window.claude = {use: async n => services[n] || null};
  try { Object.defineProperty(navigator, 'clipboard', {value:{writeText: async t => B.copy(String(t))}, configurable:true}); } catch(e){}
})();
