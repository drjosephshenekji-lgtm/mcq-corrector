/* Reader for the bubble answer sheet (corner markers + shaded circles). */
(function(){
  const G = {"page": [210, 297], "markers": [[12, 12], [198, 12], [12, 285], [198, 285]], "markerSize": 8, "orient": [24, 12], "orientSize": 4, "bubbleR": 2.4, "model": {"y": 66, "x": {"A": 156, "B": 168}}, "digits": {"cols": 10, "x0": 20, "dx": 6.6, "y0": 58, "dy": 5.3}, "questions": {"perCol": 20, "colRight": [196, 134, 72], "y0": 122, "dy": 8, "letterDx": [-14, -23, -32, -41]}};

  const S = 5; // pixels per mm in the straightened sheet
  const PW = Math.round(G.page[0] * S), PH = Math.round(G.page[1] * S);

  function markers(gray){
    const cv = window.cv;
    const bin = new cv.Mat(); cv.adaptiveThreshold(gray, bin, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 51, 15);
    const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)); cv.morphologyEx(bin, bin, cv.MORPH_OPEN, k);
    const cs = new cv.MatVector(), hi = new cv.Mat();
    cv.findContours(bin, cs, hi, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const minA = gray.rows * gray.cols * 0.00012, maxA = gray.rows * gray.cols * 0.02;
    const cand = [];
    for(let i = 0; i < cs.size(); i++){
      const c = cs.get(i), a = cv.contourArea(c); if(a < minA || a > maxA) continue;
      const r = cv.minAreaRect(c), w = r.size.width, h = r.size.height; if(!w || !h) continue;
      const asp = Math.max(w, h) / Math.min(w, h), fill = a / (w * h);
      if(asp < 1.35 && fill > 0.88) cand.push({x:r.center.x, y:r.center.y, a, s:Math.sqrt(a)});
    }
    [bin, k, cs, hi].forEach(m => m.delete());
    return cand;
  }

  // choose the 4 big corner squares and the small orientation square next to one of them
  function pickCorners(cand){
    if(cand.length < 4) return null;
    const big = cand.slice().sort((p, q) => q.a - p.a);
    let best = null;
    // the four corner squares are the same size and the largest squares on the page
    for(let i = 0; i + 3 < Math.min(big.length, 10); i++){
      const grp = big.slice(i, i + 4); const ratio = grp[3].a / grp[0].a; if(ratio < 0.45) continue;
      const cx = grp.reduce((t, p) => t + p.x, 0) / 4, cy = grp.reduce((t, p) => t + p.y, 0) / 4;
      const srt = grp.slice().sort((p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx));
      // spread check: they must form a large quadrilateral
      const area = Math.abs(srt.reduce((t, p, j) => { const q = srt[(j + 1) % 4]; return t + p.x * q.y - q.x * p.y; }, 0)) / 2;
      if(!best || area > best.area) best = {srt, area, s:grp[3].s};
    }
    if(!best) return null;
    // orientation square: smaller, close to one corner
    const pts = best.srt; let oi = -1, od = 1e9;
    for(const c of cand){
      if(c.a > best.srt.reduce((m, p) => Math.min(m, p.a), 1e18) * 0.6 || c.a < best.srt[0].a * 0.08) continue;
      pts.forEach((p, j) => { const d = Math.hypot(p.x - c.x, p.y - c.y); if(d < od && d < best.s * 3.2){ od = d; oi = j; } });
    }
    return {pts, oi};
  }

  function readBubbleSheet(canvas){
    const cv = window.cv;
    const src = cv.imread(canvas);
    const sc = Math.min(1, 2200 / Math.max(src.cols, src.rows));
    const img = new cv.Mat(); cv.resize(src, img, new cv.Size(Math.round(src.cols * sc), Math.round(src.rows * sc)), 0, 0, cv.INTER_AREA); src.delete();
    const gray = new cv.Mat(); cv.cvtColor(img, gray, cv.COLOR_RGBA2GRAY);
    const pc = pickCorners(markers(gray));
    if(!pc){ img.delete(); gray.delete(); return {ok:false, reason:'Answer sheet not found. Show the whole sheet with its 4 black corner squares.'}; }
    // pts are in clockwise order starting near "left"; rotate so the orientation square's corner is top-left
    const order = pc.oi >= 0 ? [0, 1, 2, 3].map(i => pc.pts[(pc.oi + i) % 4]) : pc.pts;
    const M = G.markers; // tl, tr, bl, br centres in mm
    const dst = [M[0], M[1], M[3], M[2]].map(([x, y]) => [x * S, y * S]); // tl, tr, br, bl (clockwise)
    const from = cv.matFromArray(4, 1, cv.CV_32FC2, order.flatMap(p => [p.x, p.y]));
    const to = cv.matFromArray(4, 1, cv.CV_32FC2, dst.flat());
    const T = cv.getPerspectiveTransform(from, to);
    const warp = new cv.Mat(); cv.warpPerspective(gray, warp, T, new cv.Size(PW, PH), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    const color = new cv.Mat(); cv.warpPerspective(img, color, T, new cv.Size(PW, PH), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    // even out lighting
    { const bg = new cv.Mat(), kb = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(25, 25));
      cv.dilate(warp, bg, kb); cv.GaussianBlur(bg, bg, new cv.Size(61, 61), 0); cv.divide(warp, bg, warp, 235); bg.delete(); kb.delete(); }
    const fillOf = (xmm, ymm) => { // share of dark pixels inside the circle
      const cx = xmm * S, cy = ymm * S, r = G.bubbleR * S * 0.78; let n = 0, d = 0;
      for(let y = Math.floor(cy - r); y <= cy + r; y++) for(let x = Math.floor(cx - r); x <= cx + r; x++){
        if((x - cx) ** 2 + (y - cy) ** 2 > r * r || x < 0 || y < 0 || x >= PW || y >= PH) continue;
        n++; if(warp.data[y * PW + x] < 135) d++;
      }
      return n ? d / n : 0;
    };
    const choose = (fills, labels) => { // pick the shaded circle among a group
      const base = Math.min(...fills), sc2 = fills.map(f => f - base);
      const idx = sc2.map((v, i) => i).sort((a, b) => sc2[b] - sc2[a]);
      const s1 = sc2[idx[0]], s2 = sc2[idx[1]];
      const ON = 0.22;
      if(s1 < ON) return {answer:null, status:'blank', marked:[]};
      if(s2 >= ON && s2 > s1 * 0.55) return {answer:null, status:'multiple', marked:idx.filter(i => sc2[i] >= ON && sc2[i] > s1 * 0.55).map(i => labels[i])};
      if(s1 < ON * 1.5 || s2 > s1 * 0.4) return {answer:labels[idx[0]], status:'unclear', marked:[labels[idx[0]]]};
      return {answer:labels[idx[0]], status:'ok', marked:[labels[idx[0]]]};
    };
    // orientation check: the small square must be dark
    const okOrient = fillOf(G.orient[0], G.orient[1]) > 0.5;
    // model
    const mk = Object.keys(G.model.x), mres = choose(mk.map(k => fillOf(G.model.x[k], G.model.y)), mk);
    // number
    const D = G.digits; let number = '', numIssue = false;
    for(let j = 0; j < D.cols; j++){
      const f = []; for(let k = 0; k < 10; k++) f.push(fillOf(D.x0 + j * D.dx, D.y0 + k * D.dy));
      const r = choose(f, '0123456789'.split(''));
      if(r.status === 'ok') number += r.answer; else if(r.status !== 'blank'){ numIssue = true; number += '?'; }
    }
    // answers
    const Q = G.questions, nMax = Q.perCol * Q.colRight.length, rows = [];
    for(let i = 0; i < nMax; i++){
      const c = Math.floor(i / Q.perCol), r = i % Q.perCol, xr = Q.colRight[c], y = Q.y0 + r * Q.dy;
      rows.push(choose(Q.letterDx.map(dx => fillOf(xr + dx, y)), ['A', 'B', 'C', 'D']));
    }
    // picture of the reading
    const prev = document.createElement('canvas'); prev.width = PW; prev.height = PH; cv.imshow(prev, color);
    const g = prev.getContext('2d'); g.lineWidth = 4;
    const ring = (xmm, ymm, col) => { g.strokeStyle = col; g.beginPath(); g.arc(xmm * S, ymm * S, G.bubbleR * S * 1.35, 0, 7); g.stroke(); };
    rows.forEach((res, i) => { const c = Math.floor(i / Q.perCol), r = i % Q.perCol, xr = Q.colRight[c], y = Q.y0 + r * Q.dy;
      res.marked.forEach(m => ring(xr + Q.letterDx['ABCD'.indexOf(m)], y, res.status === 'ok' ? '#0b7a4b' : '#e0115f')); });
    mres.marked.forEach(m => ring(G.model.x[m], G.model.y, '#0b7a4b'));
    // name strip
    const nameC = document.createElement('canvas'); nameC.width = Math.round(110 * S); nameC.height = Math.round(14 * S);
    nameC.getContext('2d').drawImage(prev, 92 * S, 24 * S, 106 * S, 14 * S, 0, 0, nameC.width, nameC.height);
    [img, gray, from, to, T, warp, color].forEach(m => m.delete());
    return {ok:true, okOrient, model:mres.status === 'ok' ? mres.answer : null, modelStatus:mres.status,
      number:number || null, numIssue, rows, preview:prev, nameStrip:nameC};
  }
  window.OMR = Object.assign(window.OMR || {}, {bubble:readBubbleSheet});
})();
