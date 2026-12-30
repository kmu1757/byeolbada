"use strict";
// ───────────── star system view ─────────────
const SystemView = (() => {
  let P_sky, P_star, P_planet, P_line, P_comet, star = null, orbitVAOs = [], bandN = [0,1,0], comets = [];
  const cam = { focus:[0,0,0], yaw:.4, pitch:.42, dist:30, tYaw:.4, tPitch:.42, tDist:30 };
  let VP, view, proj, invView, invVP, eye, t = 0, timeScale = 1, selected = -1, followK = 0;
  const FOV = 50 * Math.PI/180;

  function init(){
    P_sky = program(VS_FULL, FS_SYS_SKY, 'sysSky');
    P_star = program(VS_BILL, FS_SYS_STAR, 'sysStar');
    P_planet = programAsync(VS_BILL, FS_SYS_PLANET, 'sysPlanet');
    P_line = program(VS_LINE, FS_LINE, 'line');
    P_comet = program(VS_FULL, FS_COMET, 'comet');
  }
  // comets: about half the systems have one (a few two) on long, steep, tilted ellipses, met near the inner system.
  // Their own random stream, so nothing else about a system changes. Kepler's equation gives the motion: slow far out,
  // a fast swing round the star; the tails grow as the comet warms and always point away from the star.
  function makeComets(s){
    const r = mulberry32((s.seed ^ 0x2545f491) >>> 0), outer = s.planets.length ? s.planets[s.planets.length-1].visA : 10;
    const n = r() < .45 ? 0 : r() < .8 ? 1 : 2, out = [];
    for (let i = 0; i < n; i++){
      const q = Math.max(s.visR*4, outer*(.08 + r()*.25)), Q = outer*(1.2 + r()*1.1), a = (q + Q)/2, e = (Q - q)/(Q + q);
      const inc = (r() - .5)*1.3, node = r()*TAU, arg = r()*TAU;
      const R = M4mul3(rotY(node), M4mul3(rotX(inc), rotY(arg)));
      out.push({ a, e, q, R, T: 40*Math.pow(a/6, 1.5) / 5, M0: (-.06 + r()*.08)*TAU, retro: r() < .3 ? -1 : 1, size: .6 + r()*.8 });
    }
    return out;
  }
  function rotX(t){ const c = Math.cos(t), s = Math.sin(t); return [1,0,0, 0,c,-s, 0,s,c]; }
  function rotY(t){ const c = Math.cos(t), s = Math.sin(t); return [c,0,s, 0,1,0, -s,0,c]; }
  function M4mul3(A, B){ const o = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i*3+j] = A[i*3]*B[j] + A[i*3+1]*B[3+j] + A[i*3+2]*B[6+j]; return o; }
  function cometPos(c, tt){
    const M = c.M0 + c.retro*TAU*tt/c.T; let E = M;
    for (let k = 0; k < 8; k++) E -= (E - c.e*Math.sin(E) - M) / (1 - c.e*Math.cos(E));
    const x = c.a*(Math.cos(E) - c.e), z = c.a*Math.sqrt(1 - c.e*c.e)*Math.sin(E), R = c.R;
    return [R[0]*x + R[2]*z, R[3]*x + R[5]*z, R[6]*x + R[8]*z];
  }
  function drawComets(time){
    if (!comets.length) return;
    gl.useProgram(P_comet.p);
    for (const c of comets){
      const p = cometPos(c, t), v = V.norm(V.sub(cometPos(c, t + .05), p)), r = V.len(p), away = V.scale(p, 1/r);
      const act = clamp(Math.pow(c.q*1.6 / r, 1.5), 0, 1.4) * smoothstep(c.q*6, c.q*2.5, r);   // warms toward the star; far out, no tail at all
      const L = c.q*2.2*act*c.size, dustDir = V.norm(V.sub(away, V.scale(v, .18)));
      setU(P_comet, { uInvVP: invVP, uCam: eye, uHead: p, uIon: V.scale(away, L*1.25), uDust: V.scale(dustDir, L*.8),
                      uComa: c.q*.012*c.size*(.5 + act), uAct: Math.min(act, 1), uPix: 2*Math.tan(FOV/2)/canvas.height, uTime: time });
      drawFull();
    }
  }
  function enter(s, opts = {}){
    star = s; selected = opts.planet ?? -1; t = opts.time ?? 0; comets = makeComets(s);
    for (const v of orbitVAOs) gl.deleteVertexArray(v.vao);
    orbitVAOs = s.planets.map(p => { const n = 160, a = new Float32Array(n*3);
      for (let i = 0; i < n; i++){ const th = i/n*TAU; a[i*3] = Math.cos(th)*p.visA; a[i*3+2] = Math.sin(th)*p.visA; }
      return { vao: makeVAO([{ data:a, size:3 }]), n }; });
    const r = mulberry32(s.seed);
    bandN = V.norm([r() - .5, 1.2, r() - .5]);
    const outer = s.planets.length ? s.planets[s.planets.length-1].visA : 10;
    cam.tDist = cam.dist = opts.dist ?? outer * 1.9 + 6;
    cam.yaw = cam.tYaw = .4 + r(); cam.pitch = cam.tPitch = .42;
    cam.focus = [0,0,0]; followK = 0;
    if (selected >= 0){ cam.focus = planetPos(s.planets[selected], t); followK = 1; cam.dist = cam.tDist = s.planets[selected].visR * 9; }
    update(0);
  }
  function focusPoint(){ return selected >= 0 ? planetPos(star.planets[selected], t) : [0,0,0]; }
  function update(dt){
    t += dt * timeScale;
    const k = 1 - Math.exp(-dt*4);
    followK = lerp(followK, 1, 1 - Math.exp(-dt*3));
    cam.focus = V.lerp(cam.focus, focusPoint(), followK > .99 ? 1 : k*1.5);
    cam.yaw = lerp(cam.yaw, cam.tYaw, k); cam.pitch = lerp(cam.pitch, cam.tPitch, k);
    cam.dist = Math.exp(lerp(Math.log(cam.dist), Math.log(cam.tDist), k));
    const cp = Math.cos(cam.pitch);
    eye = V.add(cam.focus, [cam.dist*cp*Math.sin(cam.yaw), cam.dist*Math.sin(cam.pitch), cam.dist*cp*Math.cos(cam.yaw)]);
    proj = M4.perspective(FOV, canvas.width/canvas.height, .01, 3000); view = M4.lookAt(eye, cam.focus, [0,1,0]);
    VP = M4.mul(proj, view); invView = M4.invert(view); invVP = M4.invert(VP);
  }
  function render(time){
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.useProgram(P_sky.p); setU(P_sky, { uInvVP: invVP, uCam: eye, uRes: [canvas.width, canvas.height], uBandN: bandN, uBandC: GAL.band }); drawFull();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // orbits
    gl.useProgram(P_line.p);
    star.planets.forEach((p, i) => { setU(P_line, { uVP: VP, uColor: i === selected ? [.45,.6,.8,.5] : [.3,.4,.55,.22] });
      gl.bindVertexArray(orbitVAOs[i].vao); gl.drawArrays(gl.LINE_LOOP, 0, orbitVAOs[i].n); });
    drawComets(time);
    // bodies far → near
    const sc = star.color.map(c => c*.75 + .25);
    const [sp0, sp1] = starPositions(star, t);
    const bodies = [{ star:true, pos:sp0, d: V.len(V.sub(sp0, eye)) }].concat(sp1 ? [{ star:true, comp:true, pos:sp1, d: V.len(V.sub(sp1, eye)) }] : []).concat(star.planets.map(p => { const pos = planetPos(p, t); return { p, pos, d: V.len(V.sub(pos, eye)) }; }));
    bodies.sort((a, b) => b.d - a.d);
    for (const b of bodies){
      if (b.star){
        gl.useProgram(P_star.p);
        const c = b.comp ? star.companion : null, R = c ? c.visR : star.visR;
        setU(P_star, { uView: view, uProj: proj, uInvView: invView, uCenter: b.pos, uSize: R*6, uCam: eye, uR: R, uStarCol: c ? c.color.map(x => x*.75 + .25) : sc, uTime: time + (c ? 40 : 0),
                        uPix: 2*Math.tan(FOV/2)/canvas.height, uSeed: ((star.seed >>> 0) % 997) * .37 + (c ? 11 : 0),
                        uExpo: lerp(.2, 1, smoothstep(1.25, 4, V.len(V.sub(eye, b.pos)) / R)) });   // close to a star: stop down so its surface isn't a white glare
        drawQuad();
      } else {
        const PP = P_planet.poll(); if (!PP) continue;
        const p = b.p, rot = planetRotation(p.tilt, t * TAU / 30 * (p.day < 0 ? -1 : 1));
        gl.useProgram(PP.p);
        setU(PP, Object.assign(planetUniforms(p, time), { uView: view, uProj: proj, uInvView: invView, uCenter: b.pos,
          uSize: p.visR * (p.rings ? 2.6 : 1.15), uCam: eye, uR: p.visR, uRot: rot, uStarPos: [0,0,0], uStarCol: sc }));
        drawQuad();
      }
    }
    gl.disable(gl.BLEND);
  }
  function screenOf(p){ if (!VP) return null; const [x, y, w] = M4.project(VP, p); if (w <= 0) return null; return [(x*.5 + .5)*canvas.clientWidth, (.5 - y*.5)*canvas.clientHeight, w]; }
  function pxRadius(r, w){ return r / w * canvas.clientHeight / (2*Math.tan(FOV/2)); }
  function pick(mx, my){
    if (!VP || !star) return -1;
    let best = -1, bd = Infinity;
    star.planets.forEach((p, i) => { const s = screenOf(planetPos(p, t)); if (!s) return;
      const d = Math.hypot(s[0] - mx, s[1] - my), r = Math.max(14, pxRadius(p.visR*(p.rings ? 2 : 1), s[2]));
      if (d < r && d < bd){ bd = d; best = i; } });
    return best;
  }
  function select(i){ if (i === selected) return; selected = i; followK = 0;
    if (i >= 0) cam.tDist = star.planets[i].visR * 9; else { const outer = star.planets[star.planets.length-1].visA; cam.tDist = outer*1.9 + 6; } }
  function orbit(dx, dy){ cam.tYaw -= dx*.005; cam.tPitch = clamp(cam.tPitch + dy*.005, -1.4, 1.4); }
  // zoom: a single star can be flown down to just above its surface
  function zoom(f){ const min = selected >= 0 ? star.planets[selected].visR * 2.2 : star.visR * (star.companion ? 2.5 : 1.06); cam.tDist = clamp(cam.tDist * f, min, 400); }
  return { init, enter, update, render, ready: () => !!P_planet.poll(), get comets(){ return comets.map(c => cometPos(c, t)); }, pick, select, orbit, zoom, screenOf, pxRadius, cam,
           get star(){ return star; }, get selected(){ return selected; }, get t(){ return t; },
           get timeScale(){ return timeScale; }, set timeScale(v){ timeScale = v; } };
})();
