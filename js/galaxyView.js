"use strict";
// ───────────── galaxy view ─────────────
const GalaxyView = (() => {
  let G, P_pts, P_dust, P_bg, vaoStars, vaoNeb, vaoDust;
  const cam = { target:[0,0,0], yaw:.6, pitch:.55, dist:230, tTarget:[0,0,0], tYaw:.6, tPitch:.55, tDist:230 };
  let VP, invVP, eye, hover = -1, selected = -1, autoSpin = true, P_bh = null, P_neb = null, sceneT = null, lensOn = false, nearNeb = -1, nebK = 0, nebSeed = 0;
  const RS = .055;                                               // Schwarzschild radius of the central black hole (scene units)
  const FOV = 55 * Math.PI/180;

  let bgU = null, near = [];
  function init(galaxy){
    P_pts = program(VS_POINTS, FS_POINTS, 'points');
    P_dust = program(VS_POINTS, FS_DUST, 'dust');
    P_bg = program(VS_FULL, FS_GALAXY_BG, 'galaxyBg');
    P_bh = programAsync(VS_FULL, FS_BH, 'blackHole');
    P_neb = programAsync(VS_FULL, FS_NEB, 'nebula');
    setGalaxyData(galaxy);
  }
  // per-galaxy unresolved light for the background shader
  const LOOK = {
    barred: { ax:[1,3.2,1],     k:[40,300,2500],   w:[1.1,.35,.08], disk:[.5,.55,.8,0] },
    grand:  { ax:[1,3.4,1],     k:[50,420,3600],   w:[1.2,.4,.1],   disk:[.5,.58,.85,0] },
    flocc:  { ax:[1,3.,1],      k:[25,200,2200],   w:[.8,.3,.09],   disk:[.55,.6,.8,0] },
    ellip:  { ax:[1,1.65,1.28], k:[90,900,7000],   w:[1.4,.55,.16], disk:[0,0,0,0] },
    ring:   { ax:[1,1.3,1],     k:[25,120,900],    w:[1.3,.3,.04],  disk:[.45,.6,1,58] },
    irr:    { ax:[1,2.2,1.4],   k:[60,500,2500],   w:[.12,.1,.06],  disk:[.4,.55,.9,0] },
  };
  const KIND_ID = { barred:0, grand:0, flocc:0, ellip:1, ring:2, irr:3 };
  function freeVAO(v){ if (!v) return; gl.bindVertexArray(v); for (let i = 0; i < 3; i++){ const b = gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING); if (b) gl.deleteBuffer(b); } gl.bindVertexArray(null); gl.deleteVertexArray(v); }
  function setGalaxyData(galaxy){
    G = galaxy; [vaoStars, vaoNeb, vaoDust].forEach(freeVAO);
    const L = LOOK[GAL.kind];
    near = neighbours(GALAXY_INDEX);
    const d = [], c = [], p = [], q = [];
    for (let i = 0; i < 5; i++){
      const n = near[i];
      if (!n){ d.push(0,1,0); c.push(0,0,0); p.push(1,1,0); q.push(0,1,1); continue; }
      const L2 = n.g.kind, b = (n.g.kind === 'irr' ? .7 : 1) * clamp(1.8 / n.dist, .5, 1.1) * .6;
      d.push(...n.dir); c.push(...n.g.bulge.map(x => x*b)); p.push(n.size, n.incl, n.pa); q.push(KIND_ID[L2], n.g.arms || 2, Math.tan(n.g.pitch || .25));
    }
    bgU = { uBulgeAx: L.ax, uBulgeC: GAL.bulge, uBulgeK: L.k, uBulgeW: L.w, uDisk: L.disk, uOGd: d, uOGc: c, uOGp: p, uOGq: q,
            uBandC: [.6,.6,.7,1] };
    vaoStars = makeVAO([{ data:G.pos, size:3 }, { data:G.col, size:3 }, { data:G.size, size:1 }]);
    vaoNeb = makeVAO([{ data:G.npos, size:3 }, { data:G.ncol, size:3 }, { data:G.nsize, size:1 }]);
    vaoDust = makeVAO([{ data:G.dpos, size:3 }, { data:new Float32Array(G.dsize.length*3), size:3 }, { data:G.dsize, size:1 }]);
  }
  function eyePos(c){ const cp = Math.cos(c.pitch); return V.add(c.target, [c.dist*cp*Math.sin(c.yaw), c.dist*Math.sin(c.pitch), c.dist*cp*Math.cos(c.yaw)]); }
  function update(dt){
    if (autoSpin) cam.tYaw += dt * .012;
    const k = 1 - Math.exp(-dt*4);
    cam.target = V.lerp(cam.target, cam.tTarget, k); cam.yaw = lerp(cam.yaw, cam.tYaw, k); cam.pitch = lerp(cam.pitch, cam.tPitch, k);
    cam.dist = Math.exp(lerp(Math.log(cam.dist), Math.log(cam.tDist), k));
    eye = eyePos(cam);
    const aspect = canvas.width / canvas.height;
    const proj = M4.perspective(FOV, aspect, .05, 4000), view = M4.lookAt(eye, cam.target, [0,1,0]);
    VP = M4.mul(proj, view); invVP = M4.invert(VP);
  }
  // disc orientation: tilted against the galaxy plane, as real ones are
  const DISK_R = (() => { const t = .16, s = .3, ey = V.norm([Math.sin(s)*Math.cos(t), Math.cos(t), Math.sin(t)]), ex = V.norm(V.cross(ey, [0,0,1])), ez = V.cross(ex, ey);
    return [...ex, ...ey, ...ez]; })();
  function render(time){
    const bh = P_bh.poll(), dEye = V.len(eye);
    lensOn = !!bh && dEye < RS * 1400;
    if (lensOn && (!sceneT || sceneT.w !== canvas.width || sceneT.h !== canvas.height)){ freeTarget(sceneT); sceneT = makeTarget(canvas.width, canvas.height); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, lensOn ? sceneT.f : null); gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.useProgram(P_bg.p); setU(P_bg, Object.assign({ uInvVP: invVP, uCam: eye, uRes: [canvas.width, canvas.height], uBandN: V.norm([.3, .8, .5]) }, bgU)); drawFull();
    gl.enable(gl.BLEND);
    const px = canvas.height / (2*Math.tan(FOV/2));
    gl.useProgram(P_pts.p);
    gl.blendFunc(gl.ONE, gl.ONE);
    setU(P_pts, { uVP: VP, uCam: eye, uPx: px, uScale: .8, uMinSize: 2.0, uSoft: 1, uFade: 1, uGain: .75 });
    gl.bindVertexArray(vaoNeb); gl.drawArrays(gl.POINTS, 0, G.nsize.length);
    gl.useProgram(P_dust.p); gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
    setU(P_dust, { uVP: VP, uCam: eye, uPx: px, uScale: 1.0, uMinSize: 2.0, uFade: 1 });
    gl.bindVertexArray(vaoDust); gl.drawArrays(gl.POINTS, 0, G.dsize.length);
    gl.useProgram(P_pts.p); gl.blendFunc(gl.ONE, gl.ONE);
    const gain = clamp(.8 + Math.log10(cam.dist)*.35, .8, 1.7);
    setU(P_pts, { uVP: VP, uCam: eye, uPx: px, uScale: .05, uMinSize: 1.6, uSoft: 0, uFade: 0, uGain: gain });
    gl.bindVertexArray(vaoStars); gl.drawArrays(gl.POINTS, 0, G.size.length);
    // landmark nebulae near the camera, as volumes
    const PN = P_neb.poll(); nearNeb = -1; nebK = 0;
    if (PN) G.lm.forEach((n, i) => {
      const d = V.len(V.sub(eye, n.pos)); if (d > n.R * 16) return;
      const k = smoothstep(n.R * 10, n.R * 1.5, d); if (k > nebK){ nebK = k; nebSeed = n.seed; }   // for the sound
      if (d < n.R * 5) nearNeb = i;
      gl.useProgram(PN.p); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      setU(PN, { uInvVP: invVP, uCam: eye, uC: n.pos, uRes: [canvas.width, canvas.height], uR: n.R, uKind: n.kind, uSeed: n.seed,
                 uA: smoothstep(n.R * 16, n.R * 7, d), uPix: 2*Math.tan(FOV/2) / canvas.height });
      drawFull();
    });
    gl.disable(gl.BLEND);
    if (lensOn){
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.useProgram(bh.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, sceneT.t); gl.uniform1i(bh.U.uScene, 0);
      setU(bh, { uInvVP: invVP, uVP: VP, uCam: eye, uRes: [canvas.width, canvas.height], uRs: RS, uTime: time, uDiskR: DISK_R });
      drawFull(); gl.bindTexture(gl.TEXTURE_2D, null);
    } else if (sceneT && dEye > RS * 1700){ freeTarget(sceneT); sceneT = null; }
  }
  // nearest bright-ish star to the cursor (in CSS pixels)
  function pick(mx, my, radius = 14){
    if (!VP) return -1;
    const W = canvas.clientWidth, H = canvas.clientHeight, pos = G.pos;
    let best = -1, bestScore = Infinity; const r2 = radius*radius;
    for (let i = 0, n = G.size.length; i < n; i++){
      const x = pos[i*3], y = pos[i*3+1], z = pos[i*3+2];
      const w = VP[3]*x + VP[7]*y + VP[11]*z + VP[15]; if (w <= .05) continue;
      const sx = ((VP[0]*x + VP[4]*y + VP[8]*z + VP[12]) / w * .5 + .5) * W - mx;
      const sy = (.5 - (VP[1]*x + VP[5]*y + VP[9]*z + VP[13]) / w * .5) * H - my;
      const d2 = sx*sx + sy*sy; if (d2 > r2) continue;
      const score = d2 - G.size[i]*30 + w*.02;
      if (score < bestScore){ bestScore = score; best = i; }
    }
    return best;
  }
  function screenOf(p){ if (!VP) return null; const [x, y, w] = M4.project(VP, p); if (w <= 0) return null; return [(x*.5 + .5)*canvas.clientWidth, (.5 - y*.5)*canvas.clientHeight, w]; }
  function focusStar(i, close){
    selected = i; autoSpin = false;
    cam.tTarget = [G.pos[i*3], G.pos[i*3+1], G.pos[i*3+2]];
    cam.tDist = close ? 4 : Math.min(cam.tDist, 40);
  }
  // the neighbouring galaxies' screen positions (CSS px) and pick radius
  function nearScreen(){
    if (!eye) return [];
    return near.map(n => { const s = screenOf(V.add(eye, V.scale(n.dir, 1500))); return s ? { n, x: s[0], y: s[1], r: Math.max(14, n.size * canvas.clientHeight / (2*Math.tan(FOV/2)) * .9) } : null; }).filter(Boolean);
  }
  function pickNear(mx, my){ let best = null, bd = Infinity; for (const s of nearScreen()){ const d = Math.hypot(s.x - mx, s.y - my); if (d < s.r && d < bd){ bd = d; best = s.n; } } return best; }
  // turn to face a direction (intergalactic jump) and pull back
  function face(dir){ autoSpin = false; selected = -1; cam.tTarget = [0,0,0]; cam.tPitch = clamp(Math.asin(-dir[1]), -1.45, 1.45); cam.tYaw = Math.atan2(-dir[0], -dir[2]);
    while (cam.tYaw - cam.yaw > Math.PI) cam.tYaw -= TAU; while (cam.tYaw - cam.yaw < -Math.PI) cam.tYaw += TAU; cam.tDist = 420; }
  // landmark nebulae: screen positions for labels, picking, and the fly-in
  function nebScreen(){ if (!eye || !G.lm) return []; return G.lm.map((n, i) => { const d = V.len(V.sub(eye, n.pos)); if (d > 170 || d < n.R * 3) return null;
    const s = screenOf(n.pos); return s ? { i, n, x: s[0], y: s[1], d } : null; }).filter(Boolean); }
  function pickNeb(mx, my){ let best = -1, bd = 22; for (const s of nebScreen()){ const d = Math.hypot(s.x - mx, s.y - my); if (d < bd){ bd = d; best = s.i; } } return best; }
  function flyToNebula(i){ const n = G.lm[i]; selected = -1; autoSpin = true; cam.tTarget = n.pos.slice(); cam.tDist = n.R * 2.8; }
  function arrive(){ selected = -1; hover = -1; cam.target = [0,0,0]; cam.tTarget = [0,0,0]; cam.dist = 2400; cam.tDist = GAL.view || 230; cam.pitch = .9; cam.tPitch = .55; autoSpin = true; }
  function resetView(){ selected = -1; cam.tTarget = [0,0,0]; cam.tDist = GAL.view || 230; cam.tPitch = .55; autoSpin = true; }
  function orbit(dx, dy){ autoSpin = false; cam.tYaw -= dx*.005; cam.tPitch = clamp(cam.tPitch + dy*.005, -1.45, 1.45); }
  function zoom(f){ cam.tDist = clamp(cam.tDist * f, V.len(cam.tTarget) < 1 ? RS * 22 : 1.5, 700); }
  return { nebScreen, pickNeb, flyToNebula, get nearNeb(){ return nearNeb; }, get nebK(){ return nebK; }, get nebSeed(){ return nebSeed; }, get lensOn(){ return lensOn; }, get coreDist(){ return eye ? V.len(eye) : 1e9; }, init, setGalaxyData, nearScreen, pickNear, face, arrive, update, render, pick, screenOf, focusStar, resetView, orbit, zoom, cam,
           get selected(){ return selected; }, set selected(v){ selected = v; }, get hover(){ return hover; }, set hover(v){ hover = v; } };
})();
