/* Offline answer-sheet reader (OpenCV.js). Finds the answer table, straightens it,
   splits it into question rows and measures the pen marks on the A–D letter boxes. */
(function(){
  // Column widths of the printed table, right to left (number, A, text A, B, text B, C, text C, D, text D).
  const COLS = [567, 425, 2410, 425, 2268, 425, 2268, 425, 2269];
  const TOTAL = COLS.reduce((a, b) => a + b, 0);
  // x-ranges as fractions of table width, measured from the LEFT edge (the table is right-to-left).
  const RANGES = (() => {
    const out = []; let right = TOTAL;
    for(const w of COLS){ out.push([(right - w) / TOTAL, right / TOTAL]); right -= w; }
    return out; // index 0 = number column (rightmost)
  })();
  const LETTER_IDX = [1, 3, 5, 7], TEXT_IDX = [2, 4, 6, 8];
  const W = 1400; // width of the straightened table

  function order4(pts){ // tl, tr, br, bl
    const s = pts.map(p => p.x + p.y), d = pts.map(p => p.x - p.y);
    return [pts[s.indexOf(Math.min(...s))], pts[d.indexOf(Math.max(...d))], pts[s.indexOf(Math.max(...s))], pts[d.indexOf(Math.min(...d))]];
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  function findTableShape(gray){
    const cv = window.cv;
    const bin = new cv.Mat(); cv.adaptiveThreshold(gray, bin, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 31, 10);
    // keep long straight strokes in any direction: the table grid; then join it into one shape
    const k3 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    cv.dilate(bin, bin, k3, new cv.Point(-1, -1), 2);
    const cs = new cv.MatVector(), hier = new cv.Mat();
    cv.findContours(bin, cs, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let best = -1, bestA = 0;
    for(let i = 0; i < cs.size(); i++){
      const c = cs.get(i), r = cv.minAreaRect(c), a = r.size.width * r.size.height;
      const fill = cv.contourArea(c) / Math.max(1, a);
      if(a > bestA && fill > 0.55){ bestA = a; best = i; }
    }
    let quad = null;
    if(best >= 0 && bestA > gray.rows * gray.cols * 0.10){
      const c = cs.get(best), hull = new cv.Mat(); cv.convexHull(c, hull, false, true);
      const peri = cv.arcLength(hull, true), ap = new cv.Mat();
      let eps = 0.01; let pts = [];
      for(let t = 0; t < 8; t++){ cv.approxPolyDP(hull, ap, eps * peri, true); if(ap.rows <= 4) break; eps *= 1.5; }
      if(ap.rows === 4){ for(let i = 0; i < 4; i++) pts.push({x:ap.data32S[i*2], y:ap.data32S[i*2+1]}); }
      else { const r = cv.minAreaRect(c); pts = cv.RotatedRect.points(r).map(p => ({x:p.x, y:p.y})); }
      quad = orderByAngle(pts); ap.delete(); hull.delete();
    }
    [bin, k3, cs, hier].forEach(m => m.delete());
    return quad;
  }
  function findTableLines(gray){
    const cv = window.cv;
    const bin = new cv.Mat(); cv.adaptiveThreshold(gray, bin, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 25, 12);
    const h = new cv.Mat(), v = new cv.Mat(), lines = new cv.Mat();
    const kh = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(Math.max(20, Math.round(gray.cols / 25)), 1));
    const kv = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(1, Math.max(20, Math.round(gray.rows / 40))));
    cv.morphologyEx(bin, h, cv.MORPH_OPEN, kh); cv.morphologyEx(bin, v, cv.MORPH_OPEN, kv);
    cv.bitwise_or(h, v, lines);
    const k3 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)); cv.dilate(lines, lines, k3);
    const cs = new cv.MatVector(), hier = new cv.Mat();
    cv.findContours(lines, cs, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let best = -1, bestA = 0;
    for(let i = 0; i < cs.size(); i++){ const a = cv.contourArea(cs.get(i)); if(a > bestA){ bestA = a; best = i; } }
    let quad = null;
    if(best >= 0 && bestA > gray.rows * gray.cols * 0.12){
      const c = cs.get(best), peri = cv.arcLength(c, true), ap = new cv.Mat();
      cv.approxPolyDP(c, ap, 0.02 * peri, true);
      let pts = [];
      if(ap.rows === 4){ for(let i = 0; i < 4; i++) pts.push({x:ap.data32S[i*2], y:ap.data32S[i*2+1]}); }
      else { const r = cv.minAreaRect(c); pts = cv.RotatedRect.points(r).map(p => ({x:p.x, y:p.y})); }
      quad = orderByAngle(pts); ap.delete();
    }
    [bin, h, v, lines, kh, kv, k3, cs, hier].forEach(m => m.delete());
    return quad;
  }
  // tilt of the long printed lines, in degrees
  function skewAngle(gray){
    const cv = window.cv;
    const e = new cv.Mat(); cv.Canny(gray, e, 60, 160);
    const ls = new cv.Mat(); cv.HoughLinesP(e, ls, 1, Math.PI / 360, 120, Math.round(gray.cols * 0.35), 12);
    const ang = [];
    for(let i = 0; i < ls.rows; i++){ const [x1, y1, x2, y2] = ls.data32S.slice(i * 4, i * 4 + 4); const a = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI; if(Math.abs(a) < 25) ang.push(a); }
    e.delete(); ls.delete();
    if(ang.length < 3) return 0;
    ang.sort((a, b) => a - b); return ang[Math.floor(ang.length / 2)];
  }
  // order corners tl, tr, br, bl for any rotation up to about 45 degrees
  function orderByAngle(pts){
    const cx = pts.reduce((t, p) => t + p.x, 0) / 4, cy = pts.reduce((t, p) => t + p.y, 0) / 4;
    const sorted = pts.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)); // starts near left, clockwise in screen coords
    // find the corner closest to the top-left direction
    let k = 0, bd = 1e9; sorted.forEach((p, i) => { const d = Math.atan2(p.y - cy, p.x - cx); const diff = Math.abs(d - (-3 * Math.PI / 4)); if(diff < bd){ bd = diff; k = i; } });
    return [0, 1, 2, 3].map(i => sorted[(k + i) % 4]);
  }

  function analyze(srcCanvas){
    const R = RANGES.map(r => r.slice());
    const cv = window.cv;
    const src = cv.imread(srcCanvas);
    // work at a moderate size
    const scale = Math.min(1, 1800 / Math.max(src.cols, src.rows));
    let img = new cv.Mat(); cv.resize(src, img, new cv.Size(Math.round(src.cols * scale), Math.round(src.rows * scale)), 0, 0, cv.INTER_AREA);
    src.delete();
    let gray = new cv.Mat(); cv.cvtColor(img, gray, cv.COLOR_RGBA2GRAY);
    const ang = skewAngle(gray);
    if(Math.abs(ang) > 0.4){
      const Mr = cv.getRotationMatrix2D(new cv.Point(img.cols / 2, img.rows / 2), ang, 1);
      const r1 = new cv.Mat(), r2 = new cv.Mat();
      cv.warpAffine(img, r1, Mr, new cv.Size(img.cols, img.rows), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
      cv.warpAffine(gray, r2, Mr, new cv.Size(img.cols, img.rows), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
      img.delete(); gray.delete(); Mr.delete(); img = r1; gray = r2;
    }
    const quad = findTableLines(gray) || findTableShape(gray);
    if(!quad){ img.delete(); gray.delete(); return {ok:false, reason:'No answer table found. Fill the frame with the sheet and use good light.'}; }
    const tw = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2, th = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2;
    if(tw < 200 || th < 150) { img.delete(); gray.delete(); return {ok:false, reason:'The table is too small in the picture. Move closer.'}; }
    const H = Math.round(W * th / tw);
    const from = cv.matFromArray(4, 1, cv.CV_32FC2, quad.flatMap(p => [p.x, p.y]));
    const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, W, 0, W, H, 0, H]);
    const M = cv.getPerspectiveTransform(from, to);
    const warp = new cv.Mat(); cv.warpPerspective(img, warp, M, new cv.Size(W, H), cv.INTER_LINEAR, cv.BORDER_REPLICATE);

    // page 1 has a line of instructions right above the table; page 2 has only blank margin there
    let aboveInk = 0;
    { const tY = Math.min(quad[0].y, quad[1].y), x0 = Math.round(Math.max(0, Math.min(quad[0].x, quad[3].x))), x1 = Math.round(Math.min(img.cols, Math.max(quad[1].x, quad[2].x)));
      const y0 = Math.round(tY - tw * 0.07), y1 = Math.round(tY - tw * 0.008);
      if(y0 > 0 && y1 > y0){ const roi = gray.roi(new cv.Rect(x0, y0, x1 - x0, y1 - y0)); const bw = new cv.Mat();
        cv.adaptiveThreshold(roi, bw, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 25, 15);
        aboveInk = cv.countNonZero(bw) / (bw.rows * bw.cols); roi.delete(); bw.delete(); } }
    // header crop (area above the table, same width), for the name and number
    let header = null;
    const topY = Math.min(quad[0].y, quad[1].y);
    const above = topY / img.rows;
    if(topY > 40){
      const x0 = Math.max(0, Math.round(Math.min(quad[0].x, quad[3].x))), x1 = Math.min(img.cols, Math.round(Math.max(quad[1].x, quad[2].x)));
      const y0 = Math.max(0, Math.round(topY - tw * 0.42));
      const r = new cv.Rect(x0, y0, Math.max(10, x1 - x0), Math.max(10, Math.round(topY) - y0));
      const roi = img.roi(r); const c = document.createElement('canvas'); cv.imshow(c, roi); roi.delete(); header = c;
    }

    // rows: horizontal lines of the straightened table
    const wg = new cv.Mat(); cv.cvtColor(warp, wg, cv.COLOR_RGBA2GRAY);
    // even out the lighting: divide by a blurred copy of the paper (text removed)
    { const bg = new cv.Mat(), kb = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 15));
      cv.dilate(wg, bg, kb); cv.GaussianBlur(bg, bg, new cv.Size(41, 41), 0);
      cv.divide(wg, bg, wg, 235); bg.delete(); kb.delete(); }
    const wb = new cv.Mat(); cv.adaptiveThreshold(wg, wb, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 25, 12);
    const hl = new cv.Mat(), vl = new cv.Mat();
    const kh = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(60, 1)), kv = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(1, 18));
    { const wb2 = new cv.Mat(); cv.adaptiveThreshold(wg, wb2, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 31, 6);
      const kc = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 1)); cv.morphologyEx(wb2, wb2, cv.MORPH_CLOSE, kc);
      cv.morphologyEx(wb2, hl, cv.MORPH_OPEN, kh); wb2.delete(); kc.delete(); }
    cv.morphologyEx(wb, vl, cv.MORPH_OPEN, kv);
    { const kd = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)); cv.dilate(hl, hl, kd); kd.delete(); }
    // Fit the column borders to the vertical lines actually printed (Word lays tables out slightly differently).
    { const colp = new Float32Array(W);
      for(let x = 0; x < W; x++){ let c = 0; for(let y = 0; y < H; y += 2) if(vl.data[y * W + x]) c++; colp[x] = c / (H / 2); }
      const peaks = [];
      for(let x = 3; x < W - 3; x++){ let m = 0; for(let d = -3; d <= 3; d++) m = Math.max(m, colp[x + d]); if(colp[x] > 0.15 && colp[x] >= m) { if(!peaks.length || x - peaks[peaks.length - 1] > 6) peaks.push(x); } }
      const inner = [...new Set(R.flat().map(f => +f.toFixed(6)))].sort((a, b) => a - b).slice(1, -1); // borders between columns
      const near = (x, tol) => { let b = null, bd = tol + 1; for(const p of peaks){ const d = Math.abs(p - x); if(d < bd){ bd = d; b = p; } } return b; };
      // 1) rough match and a straight-line fit x' = a*x + b
      const pairs = inner.map(e => [e * W, near(e * W, 35)]).filter(p => p[1] !== null);
      let a = 1, b = 0;
      if(pairs.length >= 4){ const n = pairs.length, sx = pairs.reduce((t, p) => t + p[0], 0), sy = pairs.reduce((t, p) => t + p[1], 0),
        sxx = pairs.reduce((t, p) => t + p[0] * p[0], 0), sxy = pairs.reduce((t, p) => t + p[0] * p[1], 0);
        const den = n * sxx - sx * sx; if(den) { a = (n * sxy - sx * sy) / den; b = (sy - a * sx) / n; } }
      // 2) each border goes to the nearest printed line close to the fitted position
      const map = {}; for(const e of inner){ const fx = a * e * W + b; const p = near(fx, 22); map[e.toFixed(6)] = (p !== null ? p : fx) / W; }
      for(const r of R){ for(const k of [0, 1]){ const key = (+r[k].toFixed(6)).toFixed(6); if(key in map) r[k] = map[key]; } }
    }
    // HSV for blue ink
    const rgb = new cv.Mat(); cv.cvtColor(warp, rgb, cv.COLOR_RGBA2RGB);
    const hsv = new cv.Mat(); cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    const ink = (x0, x1, y0, y1) => { // returns [blueFrac, darkFrac]
      let n = 0, b = 0, d = 0;
      for(let y = y0; y < y1; y += 1) for(let x = x0; x < x1; x += 1){
        const i = y * W + x, hh = hsv.data[i*3], ss = hsv.data[i*3+1], vv = hsv.data[i*3+2];
        n++;
        if(hh >= 95 && hh <= 140 && ss > 60 && vv > 30 && vv < 235) b++;
        if(wg.data[i] < 120) d++;
      }
      return n ? [b / n, d / n] : [0, 0];
    };
    const vcover = (x, y0, y1) => { let c = 0; for(let y = y0; y < y1; y++){ let hit = 0; for(let dx = -6; dx <= 6; dx++){ const xx = x + dx; if(xx >= 0 && xx < W && vl.data[y * W + xx]) { hit = 1; break; } } c += hit; } return c / Math.max(1, y1 - y0); };

    // Option rows are where the short vertical borders around the A-D boxes are printed;
    // question-text rows have none there. This needs no horizontal lines, so bent or faint sheets work.
    const hitAt = (x, y) => { for(let dx = -7; dx <= 7; dx++){ const xx = x + dx; if(xx >= 0 && xx < W && vl.data[y * W + xx]) return 1; } return 0; };
    const runsOf = (xs, need) => {
      const on = new Uint8Array(H);
      for(let y = 0; y < H; y++){ let c = 0; for(const x of xs) c += hitAt(x, y); on[y] = c >= need ? 1 : 0; }
      const runs = []; let st = -1, gap = 0;
      for(let y = 0; y <= H; y++){
        const v = y < H ? on[y] : 0;
        if(v){ if(st < 0) st = y; gap = 0; }
        else if(st >= 0){ gap++; if(gap > 5 || y === H){ const e = y - gap; if(e - st >= 18) runs.push([st, e]); st = -1; gap = 0; } }
      }
      return runs;
    };
    const borderX = j => [Math.round(R[LETTER_IDX[j]][0] * W), Math.round(R[LETTER_IDX[j]][1] * W)];
    const perCol = [0, 1, 2, 3].map(j => runsOf(borderX(j), 2));
    // chain rows across the four columns (rows may slope a little from right to left)
    let ref = 0; for(let j = 1; j < 4; j++) if(perCol[j].length > perCol[ref].length) ref = j;
    const shift = [0, 0, 0, 0];
    const chains = perCol[ref].map(r => {
      const c = (r[0] + r[1]) / 2, h = r[1] - r[0];
      const ly = [];
      // walk outward from the reference column so the slope is followed step by step
      const order = [ref, ...[1, 2, 3].flatMap(k => [ref - k, ref + k]).filter(j => j >= 0 && j < 4)];
      let found = 0;
      for(const j of order){
        if(j === ref){ ly[j] = r; found++; continue; }
        const nb = j < ref ? j + 1 : j - 1; // neighbour already placed
        const want = ly[nb] ? (ly[nb][0] + ly[nb][1]) / 2 + (shift[j] - shift[nb]) : c + shift[j];
        let best = null, bd = 1e9; for(const q of perCol[j]){ const d = Math.abs((q[0] + q[1]) / 2 - want); if(d < bd){ bd = d; best = q; } }
        if(best && bd < Math.max(14, h * 0.6)){ ly[j] = best; found++; shift[j] = (best[0] + best[1]) / 2 - c; }
        else { const base = ly[nb] || r, off = ly[nb] ? 0 : shift[j]; ly[j] = [base[0] + off, base[1] + off]; }
      }
      return {ly, found, y0:r[0], y1:r[1]};
    }).filter(ch => ch.found >= 3);
    const rows = [];
    for(const ch of chains){
      const ly = ch.ly, run = [ch.y0, ch.y1];
      const opt = [0, 1, 2, 3].map(j => {
        const [la, lb] = R[LETTER_IDX[j]], [ta, tb] = R[TEXT_IDX[j]];
        const lx0 = Math.round(la * W) + 5, lx1 = Math.round(lb * W) - 5;
        const tx0 = Math.round(ta * W) + 5, tx1 = Math.round(tb * W) - 5;
        const [a0, a1] = ly[j], ah = a1 - a0;
        const jy0 = Math.max(0, a0 + Math.round(ah * 0.06)), jy1 = Math.min(H, a1 - Math.round(ah * 0.06));
        const L = ink(lx0, lx1, jy0, jy1), T = ink(tx0, tx1, jy0, jy1);
        return {lb:L[0], ld:L[1], tb:T[0], td:T[1]};
      });
      const medLd = [...opt.map(o => o.ld)].sort((a, b) => a - b)[1];
      const medTd = [...opt.map(o => o.td)].sort((a, b) => a - b)[1];
      const score = opt.map(o => o.lb * 1.0 + o.tb * 0.6 + Math.max(0, o.ld - medLd) * 0.8 + Math.max(0, o.td - medTd) * 0.3);
      rows.push({y0:run[0], y1:run[1], score, ly});
    }
    // decide each row
    const results = rows.map(r => decide(r.score));
    // preview image with the reading drawn on it
    const clean = document.createElement('canvas'); clean.width = W; clean.height = H; cv.imshow(clean, warp);
    const prev = document.createElement('canvas'); prev.width = W; prev.height = H;
    cv.imshow(prev, warp);
    const g = prev.getContext('2d');
    rows.forEach((r, i) => {
      const res = results[i];
      res.marked.forEach(m => {
        const j = 'ABCD'.indexOf(m), [la, lb] = R[LETTER_IDX[j]];
        g.lineWidth = 5; g.strokeStyle = res.status === 'ok' ? '#0b7a4b' : '#e0115f';
        g.strokeRect(la * W, r.ly[j][0] + 2, (lb - la) * W, r.ly[j][1] - r.ly[j][0] - 4);
      });
      if(res.status !== 'ok'){ g.fillStyle = res.status === 'blank' ? 'rgba(180,95,0,.18)' : 'rgba(224,17,95,.18)'; g.fillRect(0, r.y0, W, r.y1 - r.y0); }
      g.fillStyle = '#e0115f'; g.font = 'bold 26px sans-serif'; g.fillText(String(i + 1), R[0][0] * W + 10, r.y1 - 8);
    });
    [img, gray, from, to, M, warp, wg, wb, hl, vl, kh, kv, rgb, hsv].forEach(m => m.delete());
    return {ok:rows.length > 0, reason:rows.length ? '' : 'No question rows found.', rows:results.map((x, i) => Object.assign(x, {y0:rows[i].y0, y1:rows[i].y1})), header, preview:prev, clean, numCol:[R[0][0], R[0][1]], aboveFrac:above, aboveInk};
  }

  function decide(score){
    const idx = [0, 1, 2, 3].sort((a, b) => score[b] - score[a]);
    const s1 = score[idx[0]], s2 = score[idx[1]];
    const BLANK = 0.3;
    const L = 'ABCD';
    if(s1 < BLANK) return {answer:null, status:'blank', marked:[], score};
    if(s2 >= BLANK && s2 > s1 * 0.5) return {answer:null, status:'multiple', marked:idx.filter(j => score[j] >= BLANK && score[j] > s1 * 0.5).map(j => L[j]), score};
    if(s1 < BLANK * 1.6) return {answer:L[idx[0]], status:'unclear', marked:[L[idx[0]]], score};
    return {answer:L[idx[0]], status:'ok', marked:[L[idx[0]]], score};
  }

  function rotated(c, deg){
    const o = document.createElement('canvas'); const g = o.getContext('2d');
    if(deg % 180){ o.width = c.height; o.height = c.width; } else { o.width = c.width; o.height = c.height; }
    g.translate(o.width / 2, o.height / 2); g.rotate(deg * Math.PI / 180); g.drawImage(c, -c.width / 2, -c.height / 2);
    return o;
  }
  // try the sheet as photographed, then turned, and keep the reading with the most questions
  function analyzeAny(c){
    let best = null;
    for(const deg of [0, 90, 270, 180]){
      let r; try { r = analyze(deg ? rotated(c, deg) : c); } catch(e){ r = {ok:false, reason:'Reading failed: ' + (e.message || e)}; }
      if(!best || (r.rows?.length || 0) > (best.rows?.length || 0)) best = r;
      if(r.ok && r.rows.length >= 3) return r;
    }
    return best;
  }
  window.OMR = {analyze:analyzeAny};
})();
