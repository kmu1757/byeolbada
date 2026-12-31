"use strict";
// ───────────── planet view: orbit → surface flight ─────────────
// GPU pipeline per planet:
//   1. bake: the low-frequency terrain (continents, ranges, ridges, craters, first erosion octaves) is rendered once
//      into a 768² float cubemap, so ray-marching reads it with one texture fetch instead of ~25 noise evaluations
//   2. per frame: probe pass (height under the camera, read back asynchronously through a PBO + fence, no GPU stall)
//   3. main ray-march into an offscreen target whose resolution follows the measured GPU time (or frame time)
//   4. Catmull-Rom upscale to the screen with full-resolution stars and dithering
const PlanetView = (() => {
  const HMAX = .034, BAKE_SIZE = 768;
  // terrain is drawn with this vertical exaggeration; altitudes near the ground are reported in real-relief units
  const RELIEF_KM = 11;
  let P_planetT = {}, planetSrc = '', P_coarse, coarseT = null, P_aur, aurT = null, P_probe, P_blit, P_bake, P_resolve, P_noise, target = null, probeT = null, cube = null, pbo = null, fence = null, timer = null, noiseTex = null;
  let TAA_OK = HALF_RENDER && !/[#&]notaa/.test(location.hash);
  const BLOOM = !/[#&]nobloom/.test(location.hash);
  const COARSE = !/[#&]nocoarse/.test(location.hash);      // #nocoarse: no cone pre-pass (comparisons, profiling)         // #nobloom turns the glow off (comparisons, profiling)
  let planet = null, star = null, bandN = [0,1,0], baked = false, bakeMs = 0;
  const cam = { P:[0,0,4], H:[0,1,0], pitch:-Math.PI/2, autoPitch:true };
  let ground = 0, groundFresh = false, sunAng = 0, daySpeed = .02, scale = .6, cruise = false, flyAnim = null;
  let ftAvg = 16.7, vsync = 16.7, gpuMs = null, adaptT = 0;
  // motion state: everything the user drives eases in and out instead of starting and stopping dead
  let vel = [0,0,0], spin = [0,0], spinAcc = [0,0], held = false, altGoal = null, intro = null;
  // gravity experience mode: drop from low altitude or jump with the planet's real surface gravity (p.g)
  const G_EARTH = 9.80665, V_JUMP = 4.2, GRAV_U = 0.000032;
  let grav = { on: false, y: 0, vy: 0, grounded: false, inWater: false, bobT: 0, airT: 0, lastAir: 0, peakH: 0, curPeak: 0, shake: 0 };
  const isWaterUnder = () => (planet.type === 'terra' || planet.type === 'ocean') && ground <= planet.vis.sea + .0015;
  function setGravity(on){
    if (!planet || planet.type === 'gas') return false;
    on = !!on;
    if (on === grav.on) return on;
    grav.on = on; grav.shake = 0; grav.airT = 0; grav.curPeak = 0; grav.bobT = 0; grav.inWater = isWaterUnder();
    if (on){
      cruise = false; flyAnim = null; intro = null; altGoal = null; vel = [0,0,0];
      const rel = Math.max(0, altitude() - minAlt());
      if (rel > 0.0035){ setAltitude(minAlt() + 0.0035); grav.y = 0.0035 / GRAV_U; }
      else grav.y = rel / GRAV_U;
      grav.vy = 0; grav.grounded = grav.y < 0.05;
      if (grav.grounded){ grav.y = 0; }
      cam.autoPitch = false; cam.pitch = Math.max(cam.pitch, -0.35);
    }
    return on;
  }
  function jump(){
    if (!planet || planet.type === 'gas') return false;
    if (!grav.on){
      setGravity(true);
      if (grav.grounded){ grav.vy = V_JUMP * (grav.inWater ? .7 : 1); grav.grounded = false; grav.airT = 0; grav.curPeak = 0; Sound.jump(); }
      return true;
    }
    if (grav.grounded || grav.inWater && grav.y < .4){
      grav.vy = V_JUMP * (grav.inWater ? .7 : 1); grav.grounded = false; grav.airT = 0; grav.curPeak = 0; Sound.jump();
      return true;
    }
    return false;
  }
  let VP, invVP;
  let FOV = 60 * Math.PI/180, EV = 0;         // photo mode can change both

  function init(){
    // debug: #def=NO_CLOUDS,NO_SHADOW,... compiles the planet shader without those parts (for GPU-time measurements)
    const defs = (/[#&]def=([A-Z_,]+)/.exec(location.hash) || [, ''])[1].split(',').filter(Boolean).map(d => '#define ' + d + '\n').join('');
    planetSrc = FS_PLANET.replace('precision highp int;\n', 'precision highp int;\n' + defs);
    planetProg({ vis: { type: TYPE_ID.terra }, type: 'terra', life: 2 });   // the most likely first landing (a living temperate world) starts compiling right away
    P_coarse = programAsync(VS_FULL, FS_COARSE.replace('precision highp int;\n', 'precision highp int;\n' + defs), 'coarse');
    P_aur = programAsync(VS_FULL, FS_AURORA, 'aurora');
    P_probe = programAsync(VS_FULL, FS_PROBE, 'probe');
    P_bake = programAsync(VS_FULL, FS_BAKE, 'bake');
    P_resolve = programAsync(VS_FULL, FS_RESOLVE, 'resolve');
    P_blit = program(VS_FULL, FS_BLIT, 'blit');
    P_noise = program(VS_FULL, FS_NOISE, 'noise');
    probeT = makeTarget(1, 1);
    cube = makeBakeTargets(BAKE_SIZE);
    pbo = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.bufferData(gl.PIXEL_PACK_BUFFER, 4, gl.STREAM_READ); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    timer = GpuTimer();
  }
  // one ray-march program per planet type (the type is a compile-time constant: the GPU compiler sees only that type's
  // surface code, which halves the compile time). Programs compile in the background as soon as a system is entered.
  // ... and per class of life: the herds, trees, fireflies, fish and plankton (NO_LIFE) and the towns and lights (NO_CIV)
  // are compiled only into the programs of planets that have them. Their output is identical elsewhere (every part is
  // gated by uLife / uCity), so a lifeless world saves a fifth of the compile time.
  const variant = p => (p.type === 'terra' || p.type === 'ocean') && p.life >= 2 ? (p.life === 3 ? '' : 'NO_CIV') : 'NO_LIFE,NO_CIV';
  function planetProg(p){
    const type = p.vis.type, v = variant(p), key = type + ':' + v;
    return P_planetT[key] || (P_planetT[key] = programAsync(VS_FULL, planetSrc.replace('precision highp int;\n', 'precision highp int;\n#define PTYPE ' + type + '\n'
      + v.split(',').filter(Boolean).map(d => '#define ' + d + '\n').join('')), 'planet' + key));
  }
  function prepare(planets){ for (const p of planets) planetProg(p); }
  const up = () => V.norm(cam.P);
  const minAlt = () => planet.type === 'gas' ? .012 : .00022;
  function enter(s, p, opts = {}){
    star = s; planet = p; cruise = false; flyAnim = null; baked = false; groundFresh = false;
    histValid = false; prevCam = null; prevBasis = null; detailSeeds(p); moons = makeMoons(p);
    // aurorae: on most worlds with air and a magnetic field (liquid-metal cores: terra, ocean, gas giants; some icy ones)
    { const r = mulberry32((p.seed ^ 0x6a09e667) >>> 0), mag = { terra: .8, ocean: .8, gas: .9, ice: .35 }[p.type] || 0;
      const on = p.vis.atmDen > 0 && r() < mag, lat = (52 + r()*20) * Math.PI/180, tilt = r()*.25, az = r()*TAU;
      aurora = on ? { k: .5 + r()*.7, m: Math.sin(lat), ax: V.norm([Math.sin(tilt)*Math.cos(az), Math.cos(tilt), Math.sin(tilt)*Math.sin(az)]) } : null; }
    vel = [0,0,0]; spin = [0,0]; spinAcc = [0,0]; held = false; altGoal = null; intro = null;
    grav = { on: false, y: 0, vy: 0, grounded: false, inWater: false, bobT: 0, airT: 0, lastAir: 0, peakH: 0, curPeak: 0, shake: 0 };
    nearProps = null;
    if (fence){ gl.deleteSync(fence); fence = null; }
    const r = mulberry32(p.seed);
    bandN = V.norm([r() - .5, 1.3, r() - .5]);
    sunAng = opts.sunAng ?? (opts.at ? Math.atan2(Math.sin(opts.at[1]*Math.PI/180), Math.cos(opts.at[1]*Math.PI/180)) - .7 : r() * TAU);
    const sun = sunDir();
    const D2R = Math.PI/180, at = opts.at;                                         // at = [lat, lon] in degrees (deep links)
    const start = at ? [Math.cos(at[0]*D2R)*Math.cos(at[1]*D2R), Math.sin(at[0]*D2R), Math.cos(at[0]*D2R)*Math.sin(at[1]*D2R)]
                     : V.norm(V.add(V.scale(sun, .2), V.norm([-sun[2], .35, sun[0]])));   // ≈ 80° from the sun: day side, terminator and the glowing limb in one view
    cam.P = V.scale(start, opts.dist ?? 2.75);
    // arrival: glide in from far away while the view swings round to the day side (deep links that set a position skip it)
    if (!opts.alt && !opts.dist && !opts.at){ const ax = V.norm(V.cross(start, [0,1,0])); intro = { t: 0, dur: 5, d0: 9, d1: 2.75, start, ax: isFinite(ax[0]) ? ax : [1,0,0] };
      cam.P = V.scale(V.rot(start, intro.ax, .55), intro.d0); }
    cam.H = V.norm(V.sub([0,1,0], V.scale(start, start[1]))); if (!isFinite(cam.H[0])) cam.H = [1,0,0];
    cam.pitch = -Math.PI/2; cam.autoPitch = true; ground = 0;
    if (opts.alt){ cam.P = V.scale(start, 1 + opts.alt); }
    if (opts.pitch !== undefined){ cam.pitch = opts.pitch; cam.autoPitch = false; }
    if (opts.head !== undefined){ const [N, E] = northEast(start); cam.H = V.norm(V.add(V.scale(N, Math.cos(opts.head)), V.scale(E, Math.sin(opts.head)))); }
    update(0, {});
  }
  // local north and east at a point of the sphere (heading 0 = north, π/2 = east)
  function northEast(u){ let N = V.sub([0,1,0], V.scale(u, u[1])); N = V.len(N) < 1e-6 ? [1,0,0] : V.norm(N); return [N, V.cross(N, u)]; }
  function sunDir(){ return V.norm([Math.cos(sunAng), .22 + .25*Math.sin(planet.tilt), Math.sin(sunAng)]); }
  const altitude = () => V.len(cam.P) - 1 - ground*HMAX;
  function viewBasis(){
    const u = up(), H = cam.H, cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const dir = V.norm(V.add(V.scale(H, cp), V.scale(u, sp))), camUp = V.norm(V.add(V.scale(H, -sp), V.scale(u, cp)));
    return { u, dir, camUp, right: V.norm(V.cross(dir, camUp)) };
  }
  function setAltitude(a){ cam.P = V.scale(up(), 1 + ground*HMAX + Math.max(a, minAlt())); }
  function drag(dx, dy){ if (flyAnim) return; intro = null; held = true; spinAcc[0] += dx; spinAcc[1] += dy; applyDrag(dx, dy); }
  function release(){ held = false; }
  function applyDrag(dx, dy){
    const alt = altitude();
    if (alt > .25){
      const k = .0035 * Math.min(1.5, alt*.9 + .15), u = up(), R = V.norm(V.cross(cam.H, u));
      cam.P = V.rot(cam.P, cam.H, -dx*k);
      cam.P = V.rot(cam.P, R, dy*k); cam.H = V.rot(cam.H, R, dy*k);
    } else {
      cam.H = V.rot(cam.H, up(), -dx*.0032);
      cam.pitch = clamp(cam.pitch - dy*.0032, -1.55, 1.3); cam.autoPitch = false;
    }
    orthonormalize();
  }
  function wheel(f){ if (flyAnim) return; if (grav.on && f > 1) setGravity(false); intro = null; altGoal = clamp((altGoal ?? altitude()) * f, minAlt(), 12); if (altGoal > .25) cam.autoPitch = true; }
  function orthonormalize(){ const u = up(); let H = V.sub(cam.H, V.scale(u, V.dot(cam.H, u))); if (V.len(H) < 1e-6) H = V.cross(u, [0,0,1]); cam.H = V.norm(H); }
  function diveTo(mx, my){
    const ndc = [mx / canvas.clientWidth * 2 - 1, 1 - my / canvas.clientHeight * 2];
    const a = mulPoint(invVP, [ndc[0], ndc[1], 1]), rd = V.norm(V.sub(a, cam.P)), ro = cam.P;
    const b = V.dot(ro, rd), c = V.dot(ro, ro) - 1.01, h = b*b - c; if (h < 0) return false;
    const tHit = -b - Math.sqrt(h); if (tHit < 0) return false;
    const q = V.norm(V.add(ro, V.scale(rd, tHit)));
    const from = up(), alt0 = altitude(), alt1 = planet.type === 'gas' ? .03 : .005;
    const travel = V.norm(V.sub(q, V.scale(from, V.dot(q, from))));
    intro = null; altGoal = null; vel = [0,0,0]; grav.on = false;
    flyAnim = { from, to: q, alt0, alt1, t: 0, dur: 3.6, H1: isFinite(travel[0]) ? travel : cam.H, pitch0: cam.pitch };
    cruise = false; return true;
  }
  function mulPoint(m, p){ const x = m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12], y = m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13], z = m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14], w = m[3]*p[0]+m[7]*p[1]+m[11]*p[2]+m[15]; return [x/w, y/w, z/w]; }
  function slerp(a, b, t){ const d = clamp(V.dot(a, b), -1, 1), th = Math.acos(d); if (th < 1e-5) return b; const s = Math.sin(th);
    return V.add(V.scale(a, Math.sin((1-t)*th)/s), V.scale(b, Math.sin(t*th)/s)); }

  function update(dt, keys){
    if (baked) sunAng += dt * daySpeed;                         // the clock starts with the first rendered frame (links keep their time of day)
    if (flyAnim){
      const f = flyAnim; f.t += dt; const k = easeInOut(clamp(f.t / f.dur, 0, 1));
      const dirN = V.norm(slerp(f.from, f.to, k));
      const alt = Math.exp(lerp(Math.log(f.alt0), Math.log(f.alt1), k));
      cam.P = V.scale(dirN, 1 + ground*HMAX + alt);
      cam.H = V.lerp(cam.H, f.H1, Math.min(1, dt*2.5)); orthonormalize();
      cam.pitch = lerp(f.pitch0, -.18, smooth(clamp((k - .35)/.65, 0, 1))); cam.autoPitch = false;
      if (f.t >= f.dur) flyAnim = null;
    } else if (dt > 0){
      if (intro){                                                     // arrival glide: fast at first, settling softly
        intro.t += dt; const u = clamp(intro.t / intro.dur, 0, 1), k = 1 - Math.pow(1 - u, 3.2);
        cam.P = V.scale(V.rot(intro.start, intro.ax, (1 - k) * .55), lerp(intro.d0, intro.d1, k)); orthonormalize();
        if (u >= 1 || keys.any) intro = null;
      }
      // drag momentum: after a flick the view keeps turning briefly and slows down
      if (spinAcc[0] || spinAcc[1]){ const a = 1 - Math.exp(-dt*25); spin = [lerp(spin[0], spinAcc[0]/dt, a), lerp(spin[1], spinAcc[1]/dt, a)]; spinAcc = [0,0]; }
      else { const d = Math.exp(-dt*(held ? 14 : 3.2)); spin = [spin[0]*d, spin[1]*d]; if (!held && Math.hypot(spin[0], spin[1]) > 2) applyDrag(spin[0]*dt, spin[1]*dt); }
      if (altGoal !== null){                                          // smooth zoom, in log space
        const a0 = Math.max(altitude(), 1e-6), a1 = Math.exp(lerp(Math.log(a0), Math.log(altGoal), 1 - Math.exp(-dt*6)));
        setAltitude(a1); if (Math.abs(Math.log(a1/altGoal)) < .003) altGoal = null;
      }
      if (grav.on){
        if (keys.q || keys.e){ setGravity(false); }
        else {
          const b = viewBasis(), g = Math.max(.02, planet.gravity || 1) * G_EARTH;
          grav.inWater = isWaterUnder();
          const ws = (grav.inWater ? 0.00038 : 0.00062) * (keys.shift ? 2.2 : 1);
          const fwd = V.norm(V.sub(b.dir, V.scale(b.u, V.dot(b.dir, b.u))));
          let mv = [0,0,0];
          if (keys.w) mv = V.add(mv, fwd); if (keys.s) mv = V.sub(mv, fwd);
          if (keys.d) mv = V.add(mv, b.right); if (keys.a) mv = V.sub(mv, b.right);
          vel = V.lerp(vel, V.scale(mv, ws), 1 - Math.exp(-dt*7));
          if (V.len(vel) > 1e-9) cam.P = V.add(cam.P, V.scale(vel, dt));
          if (grav.grounded && V.len(mv) > 0) grav.bobT += dt * (keys.shift ? 11 : 7.5);
          if (!grav.grounded){
            grav.vy -= g * (grav.inWater && grav.y < 0 ? .25 : 1) * dt;
            grav.y += grav.vy * dt;
            grav.airT += dt;
            if (grav.y > grav.curPeak) grav.curPeak = grav.y;
            if (grav.y <= 0){
              const impact = Math.abs(grav.vy);
              grav.y = 0; grav.vy = 0; grav.grounded = true;
              grav.lastAir = grav.airT; grav.peakH = grav.curPeak;
              grav.shake = Math.min(1, impact / 10);
              if (grav.inWater) Sound.splash(); else Sound.land(grav.shake);
            }
          }
          grav.shake *= Math.exp(-dt*9);
          const bob = grav.grounded && V.len(mv) > 0 ? Math.sin(grav.bobT) * (grav.inWater ? 0.000009 : 0.000005) : 0;
          setAltitude(minAlt() + grav.y * GRAV_U + Math.max(0, bob));
        }
      }
      if (!grav.on){
      const b = viewBasis(), alt = altitude();
      const speed = (alt + .0005) * (keys.shift ? 3.5 : 1) * .9;
      let mv = [0,0,0];
      if (keys.w) mv = V.add(mv, b.dir); if (keys.s) mv = V.sub(mv, b.dir);
      if (keys.d) mv = V.add(mv, b.right); if (keys.a) mv = V.sub(mv, b.right);
      if (keys.e) mv = V.add(mv, b.u); if (keys.q) mv = V.sub(mv, b.u);
      if (alt > .25 && !keys.w && !keys.s && !keys.e && !keys.q){            // orbit-style glide
        if (cruise) cam.P = V.rot(cam.P, V.norm(V.cross(b.u, cam.H)), -speed*dt*.6);
        if (keys.a || keys.d) cam.P = V.rot(cam.P, cam.H, (keys.d ? -1 : 1) * speed*dt*.6);
      } else {
        if (cruise) mv = V.add(mv, V.scale(b.dir, .5));
        vel = V.lerp(vel, V.scale(mv, speed), 1 - Math.exp(-dt*(V.len(mv) > 0 ? 4 : 6)));   // accelerate, then coast to a stop
        if (V.len(vel) > 1e-9) cam.P = V.add(cam.P, V.scale(vel, dt));
      }
      if (cam.autoPitch){ const tp = lerp(-Math.PI/2, -.22, smoothstep(.25, .008, alt)); cam.pitch = lerp(cam.pitch, tp, 1 - Math.exp(-dt*3)); }
      if (alt > .25 && !cam.autoPitch && !keys.any) cam.autoPitch = true;
      }
    }
    const alt = altitude();
    if (alt < minAlt()) setAltitude(minAlt());
    if (alt > 12) setAltitude(12);
    orthonormalize();
    const b = viewBasis();
    const eyeP = grav.on && grav.shake > .01 ? V.sub(cam.P, V.scale(b.u, Math.sin(grav.shake*18)*grav.shake*0.000018)) : cam.P;
    const proj = M4.perspective(FOV, canvas.width/canvas.height, 1e-4, 200);
    const view = M4.lookAt(eyeP, V.add(eyeP, b.dir), b.camUp);
    VP = M4.mul(proj, view); invVP = M4.invert(VP);
  }

  function bake(PB, pu){
    const t0 = performance.now();
    gl.useProgram(PB.p); setU(PB, Object.assign({}, pu, { uSize: BAKE_SIZE }));
    gl.bindFramebuffer(gl.FRAMEBUFFER, cube.f); gl.viewport(0, 0, BAKE_SIZE, BAKE_SIZE); gl.disable(gl.BLEND);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    for (let i = 0; i < 6; i++){
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, cube.a, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, cube.b, 0);
      gl.uniform1i(PB.U.uFace, i); drawFull();
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    baked = true; bakeMs = performance.now() - t0;
  }
  function readGround(){
    if (fence){
      const st = gl.getSyncParameter(fence, gl.SYNC_STATUS);
      if (st !== gl.SIGNALED) return false;
      const px = new Uint8Array(4); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteSync(fence); fence = null;
      ground = planet.type === 'gas' ? 0 : px[0]/255 + px[1]/255/255; groundFresh = true; cloudOver = px[2]/255;
    }
    return true;
  }
  // ── live detail domain. Octave k samples the noise at M_k·n + c_k with M_k = 4.96·(2.03·ROT)^k (column-major).
  // The shader evaluates M_k·(n − n_cam) + [(M_k·n_cam + c_k) mod NOISE_PERIOD]: the bracket is computed here in double precision.
  const ROT = [0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64];
  const m3m = (A, B) => { const C = new Array(9); for (let j = 0; j < 3; j++){ const c = m3mul(A, [B[3*j], B[3*j+1], B[3*j+2]]); C[3*j] = c[0]; C[3*j+1] = c[1]; C[3*j+2] = c[2]; } return C; };
  const M_OCT = (() => { const out = []; let M = [4.96,0,0, 0,4.96,0, 0,0,4.96]; const R2 = ROT.map(v => v*2.03);
    for (let k = 0; k <= 17; k++){ out.push(M); M = m3m(R2, M); } return out; })();
  let detC = [], micC = [];
  function detailSeeds(p){
    const r = mulberry32((p.seed ^ 0x5bd1e995) >>> 0);
    detC = []; for (let i = 0; i < 12; i++) detC.push([r()*NOISE_PERIOD, r()*NOISE_PERIOD, r()*NOISE_PERIOD]);
    micC = [[r()*8, r()*8, r()*8], [r()*8, r()*8, r()*8]];
  }
  const wrapP = v => v - NOISE_PERIOD*Math.floor(v/NOISE_PERIOD);
  // ── the sky seen from the planet: its moons (discs with phases and eclipses) and the system's other planets (points) ──
  // Everything fixed in space turns with the planet exactly like the sun does: v_sky = rotY(sunAng) · v_inertial.
  let moons = [], aurora = null;
  const MOON_COLS = [[.5,.48,.45], [.6,.58,.56], [.58,.46,.36], [.78,.8,.84], [.68,.6,.4], [.44,.42,.41]];
  function makeMoons(p){
    const r = mulberry32((p.seed ^ 0x2c1b3c6d) >>> 0), gas = p.type === 'gas', out = [];
    for (let i = 0; i < Math.min(p.moons, 4); i++){
      // distance and radius in planet radii; the first moon of a rocky world may be a large one, like ours
      const D = gas ? 6 + i*5 + r()*6 : i === 0 ? 9 + r()*25 : 35 + r()*70;
      const R = gas ? .025 + r()*.035 : i === 0 ? .16 + r()*.3 : .05 + r()*.12;
      // orbital angle gained per radian the planet turns (Kepler: ∝ D^-1.5); inner moons of slow rotators can outrun the sky
      const k = (gas ? .24*Math.pow(6/D, 1.5)*(p.day/10) : .037*Math.pow(60/D, 1.5)*(p.day/24)) * (.85 + r()*.3);
      out.push({ D, R, k, node: r()*TAU, inc: (r() - .5)*.14, ph: r()*TAU, col: pick(r, MOON_COLS) });
    }
    return out;
  }
  const rotY = (v, a) => { const c = Math.cos(a), s = Math.sin(a); return [v[0]*c - v[2]*s, v[1], v[0]*s + v[2]*c]; };
  function moonPos(m){
    const th = m.ph + sunAng*m.k, cn = Math.cos(m.node), sn = Math.sin(m.node), ci = Math.cos(m.inc), si = Math.sin(m.inc);
    const o = V.add(V.scale([cn, 0, sn], Math.cos(th)), V.scale([-sn*ci, si, cn*ci], Math.sin(th)));
    return rotY(V.scale(o, m.D), sunAng);
  }
  // fraction of disc 1 covered by disc 2 (angular radii r1, r2, separation d)
  function discOverlap(d, r1, r2){
    if (d >= r1 + r2) return 0;
    if (d <= Math.abs(r2 - r1)) return r2 >= r1 ? 1 : r2*r2/(r1*r1);
    const a = r1*r1*Math.acos(clamp((d*d + r1*r1 - r2*r2)/(2*d*r1), -1, 1)) + r2*r2*Math.acos(clamp((d*d + r2*r2 - r1*r1)/(2*d*r2), -1, 1))
            - .5*Math.sqrt(Math.max(0, (-d + r1 + r2)*(d + r1 - r2)*(d - r1 + r2)*(d + r1 + r2)));
    return a / (Math.PI*r1*r1);
  }
  const sunSize = () => clamp(.012 * Math.sqrt(star.R) / Math.sqrt(Math.max(.05, planet.a)), .004, .08);
  let eclipse = 0;
  function moonUniforms(){
    const S = sunDir(), D = new Float32Array(12), A = new Float32Array(12), C = new Float32Array(12);
    eclipse = 0;
    moons.forEach((m, i) => {
      const M = moonPos(m), rel = V.sub(M, cam.P), dist = V.len(rel), dir = V.scale(rel, 1/dist), ang = Math.asin(Math.min(.99, m.R/dist));
      const along = V.dot(M, S), perp = V.len(V.sub(M, V.scale(S, along)));            // inside the planet's shadow?
      D.set(dir, i*3); A.set([ang, along < 0 ? smoothstep(1 + m.R, 1 - m.R, perp) : 0, dist], i*3); C.set(m.col, i*3);
      eclipse = Math.max(eclipse, discOverlap(Math.acos(clamp(V.dot(dir, S), -1, 1)), sunSize(), ang));
    });
    // moonlight from the brightest moon above the horizon: ∝ lit fraction · solid angle, scaled for night-adapted eyes
    let ml = [0, 1, 0], mc = [0, 0, 0], best = 0; const u = up();
    moons.forEach((m, i) => { const d = Array.from(D.subarray(i*3, i*3 + 3)), lit = (1 - V.dot(d, S))/2 * (1 - A[i*3 + 1]);
      const k = lit * Math.pow(m.R / A[i*3 + 2], 2) * 90 * smoothstep(-.05, .1, V.dot(d, u));
      if (k > best){ best = k; ml = d; } });
    best = Math.min(best, .06); mc = [.55*best, .68*best, 1*best];
    const c = Math.cos(sunAng), s = Math.sin(sunAng);
    return { uMoonL: ml, uMoonC: mc, uBodyD: D, uBodyA: A, uBodyC: C, uSkyR: new Float32Array([c,0,-s, 0,1,0, s,0,c]) };
  }
  const PT_COL = { terra:[.75,.85,1], ocean:[.7,.82,1], desert:[1,.85,.62], ice:[.9,.95,1], lava:[1,.62,.42], barren:[.86,.82,.78], gas:[1,.9,.72] };
  function planetPoints(){
    const D = new Float32Array(18), C = new Float32Array(18);
    const S0 = V.norm([1, .22 + .25*Math.sin(planet.tilt), 0]), Z = V.norm(V.cross([0,0,1], S0)), Y = V.cross(Z, S0);
    const days = sunAng / TAU * planet.day / 24;
    const pos = q => { const th = q.phase + days*TAU/q.period; return [Math.cos(th)*q.a, Math.sin(th)*q.a]; };
    const Pi = pos(planet), li = Math.hypot(Pi[0], Pi[1]), u = [-Pi[0]/li, -Pi[1]/li], w = [-u[1], u[0]], S = sunDir(), list = [];
    for (const q of star.planets){
      if (q === planet) continue;
      const Pj = pos(q), rel = [Pj[0] - Pi[0], Pj[1] - Pi[1]], dAU = Math.hypot(rel[0], rel[1]);
      const zi = Math.sin(q.seed % 6283 / 1000) * .03 * dAU;                              // a slightly inclined orbit
      const dir = rotY(V.norm(V.add(V.add(V.scale(S0, rel[0]*u[0] + rel[1]*u[1]), V.scale(Y, rel[0]*w[0] + rel[1]*w[1])), V.scale(Z, zi))), sunAng);
      const lj = Math.hypot(Pj[0], Pj[1]), phase = (1 + (Pj[0]*rel[0] + Pj[1]*rel[1]) / (lj*dAU)) / 2;   // lit fraction: (1 + cos(sun-planet-us angle)) / 2
      const x = Math.pow(q.radiusKm / (dAU*1.496e8), 2) * phase / (q.a*q.a) * (q.type === 'gas' || q.type === 'ice' || q.type === 'ocean' ? .6 : .3);
      const I = Math.min(3, 1.6*Math.sqrt(x / 5.3e-9)) * smoothstep(.1, .25, Math.acos(clamp(V.dot(dir, S), -1, 1)));   // lost in the glare near the sun
      list.push({ dir, I, col: PT_COL[q.type] || [1,1,1] });
    }
    list.sort((a, b) => b.I - a.I);
    list.slice(0, 6).forEach((p, i) => { D.set(p.dir, i*3); C.set(p.col.map(c => c*p.I), i*3); });
    // binary: the companion swings to either side of the sun (and passes behind or in front of it) every few days
    let S2 = [0,1,0], S2C = [0,0,0], S2R = 0;
    const c = star.companion;
    if (c){
      const ph = c.phase + days / c.periodD * TAU, off = c.sepAU / planet.a, th = Math.atan(off*Math.sin(ph));
      S2 = rotY(V.norm(V.add(V.scale(S0, Math.cos(th)), V.scale(Y, Math.sin(th)))), sunAng);
      S2R = sunSize() * Math.sqrt(c.R / star.R) * .9;
      const behind = Math.cos(ph) > 0 ? smoothstep(sunSize()*.9, sunSize() + S2R, Math.abs(th)) : 1;   // hidden behind the primary's disc
      S2C = c.color.map(x => (x*.85 + .15) * behind);
    }
    return { uPtD: D, uPtC: C, uS2D: S2, uS2C: S2C, uS2R: S2R };
  }
  function detailUniforms(ncam){
    const off = new Float32Array(36);
    for (let i = 0; i < 12; i++){ const v = m3mul(M_OCT[6 + i], ncam); for (let c = 0; c < 3; c++) off[3*i + c] = wrapP(v[c] + detC[i][c]); }
    const mo = (k, c) => { const v = m3mul(M_OCT[k], ncam); return [wrapP(v[0] + c[0]), wrapP(v[1] + c[1]), wrapP(v[2] + c[2])]; };
    return { uCamN: ncam, uDetM: new Float32Array(M_OCT[6]), uDetOff: off,
             uMic13: new Float32Array(M_OCT[13]), uMic15: new Float32Array(M_OCT[15]), uMicO13: mo(13, micC[0]), uMicO15: mo(15, micC[1]) };
  }
  // ── temporal upsampling state ──
  const halton = (i, b) => { let f = 1, r = 0; while (i > 0){ f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
  const JIT = Array.from({ length: 32 }, (_, i) => [halton(i + 1, 2) - .5, halton(i + 1, 3) - .5]);
  let frameN = 0, prevBasis = null, prevCam = null, histValid = false, hist = [null, null], histW = 0, histH = 0, histI = 0;
  function ensureTargets(W, H, ldr = !HALF_RENDER){
    if (!target || target.w !== W || target.h !== H){
      // one RGBA16F target: colour + (hit distance or −sky visibility) in alpha. (A second R32F attachment for the distance
      // made ANGLE/D3D11 on Intel run the ray-march ~10× slower.)
      if (target){ gl.deleteTexture(target.c); gl.deleteFramebuffer(target.f); }
      const c = !ldr ? makeTex(W, H, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR) : makeTex(W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
      let f = makeFB([c]);
      if (!f && !ldr){ gl.deleteTexture(c); TAA_OK = false; return ensureTargets(W, H, true); }
      target = { c, f, w: W, h: H };
      // cone pre-pass target: one texel per 4×4 block (16-bit float distance; if it cannot be rendered the pass is skipped)
      if (coarseT){ gl.deleteTexture(coarseT.c); gl.deleteFramebuffer(coarseT.f); coarseT = null; }
      if (!ldr){ const cw = Math.ceil(W/4), ch = Math.ceil(H/4), cc = makeTex(cw, ch, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST), cf = makeFB([cc]);
        if (cf) coarseT = { c: cc, f: cf, w: cw, h: ch }; else gl.deleteTexture(cc); }
      // aurora layer: half resolution, filtered (it is soft)
      if (aurT){ gl.deleteTexture(aurT.c); gl.deleteFramebuffer(aurT.f); aurT = null; }
      { const aw = Math.ceil(W/2), ah = Math.ceil(H/2), ac = makeTex(aw, ah, ldr ? gl.RGBA8 : gl.RGBA16F, gl.RGBA, ldr ? gl.UNSIGNED_BYTE : gl.HALF_FLOAT, gl.LINEAR), af = makeFB([ac]);
        if (af) aurT = { c: ac, f: af, w: aw, h: ah }; else gl.deleteTexture(ac); }
    }
    if (TAA_OK && (histW !== canvas.width || histH !== canvas.height)){
      for (const h of hist) if (h){ gl.deleteTexture(h.t); gl.deleteFramebuffer(h.f); }
      histW = canvas.width; histH = canvas.height;
      hist = [0, 1].map(() => { const t = makeTex(histW, histH, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR); return { t, f: makeFB([t]) }; });
      if (!hist[0].f || !hist[1].f) TAA_OK = false;
      histValid = false;
    }
  }
  function render(time){
    const PL = planetProg(planet).poll(), PR = P_probe.poll(), PB = P_bake.poll(), PS = P_resolve.poll();
    const blank = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); };
    if (!PL || !PR || !PB || !PS) return blank();
    if (!noiseTex) noiseTex = makeNoise3D(P_noise);
    const pu = planetUniforms(planet, time);
    if (!baked){ bake(PB, pu); histValid = false; return blank(); }
    // resolution: limit the ray-marched pixel count on high-DPI screens
    const maxScale = Math.min(1, Math.sqrt(maxPix / (canvas.width*canvas.height)));
    const s = Math.min(scale, maxScale);
    // reallocate only on a real change (≥ 3 %) so the adaptive scale does not churn textures every few frames
    let W = Math.max(64, Math.round(canvas.width*s)), H = Math.max(64, Math.round(canvas.height*s));
    if (target && Math.abs(W - target.w) < target.w*.03 && Math.abs(H - target.h) < target.h*.03 && target.w <= canvas.width && target.h <= canvas.height){ W = target.w; H = target.h; }
    ensureTargets(W, H);
    const taa = TAA_OK;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube.a);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube.b);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_3D, noiseTex);
    const ncam = up().map(Math.fround), du = detailUniforms(ncam);
    const bindTerrain = P => { gl.uniform1i(P.U.uBaseA, 1); gl.uniform1i(P.U.uBaseB, 2); gl.uniform1i(P.U.uNoise, 3); };
    // probe the ground below (async readback: results arrive a frame or two later)
    if (readGround()){
      gl.bindFramebuffer(gl.FRAMEBUFFER, probeT.f); gl.viewport(0, 0, 1, 1); gl.disable(gl.BLEND);
      gl.useProgram(PR.p); setU(PR, Object.assign({}, pu, du, { uDir: ncam })); bindTerrain(PR); drawFull();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
    }
    // camera basis (rotation only: positions enter the shaders relative to the camera)
    const b = viewBasis(), tanY = Math.tan(FOV/2), tanX = tanY * canvas.width/canvas.height;
    const jit = taa ? JIT[frameN++ % JIT.length] : [0, 0];
    const outH = taa ? canvas.height : target.h;
    const camU = { uCam: cam.P, uFwd: b.dir, uRight: b.right, uUp: b.camUp, uTan: [tanX, tanY], uLow: [target.w, target.h], uPix: 2*tanY / Math.sqrt(outH * target.h) * 1.2,
                   uCone: 2*tanY / target.h * 3.6 };     // cone: half-diagonal of a 4×4 block plus the jitter, in radians
    // cone pre-pass, in low flight only: there grazing rays skim the terrain for long distances, and skipping most of that pays;
    // from higher up the rays meet the ground steeply and the extra pass costs more than it saves (measured). Not for gas giants.
    const PC = COARSE && coarseT && planet.type !== 'gas' && altitude() < .03 ? P_coarse.poll() : null;
    timer.begin();                                               // GPU time: both passes
    if (PC){
      gl.bindFramebuffer(gl.FRAMEBUFFER, coarseT.f); gl.viewport(0, 0, coarseT.w, coarseT.h);
      gl.useProgram(PC.p); setU(PC, Object.assign({}, pu, du, camU)); bindTerrain(PC); drawFull();
    }
    // aurora pass
    const PA = aurora && aurT ? P_aur.poll() : null;
    if (PA){
      gl.bindFramebuffer(gl.FRAMEBUFFER, aurT.f); gl.viewport(0, 0, aurT.w, aurT.h);
      gl.useProgram(PA.p); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_3D, noiseTex); gl.uniform1i(PA.U.uNoise, 3);
      setU(PA, { uCam: cam.P, uFwd: b.dir, uRight: b.right, uUp: b.camUp, uTan: [tanX, tanY], uLow: [aurT.w, aurT.h], uSun: sunDir(), uTime: time,
                 uAurora: aurora.k, uAurM: aurora.m, uAurAx: aurora.ax });
      drawFull();
    }
    // main pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.f); gl.viewport(0, 0, target.w, target.h);
    gl.useProgram(PL.p);
    // unit 4 always: an unset sampler would point at unit 0, which may hold this very target (a feedback loop)
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, PC ? coarseT.c : null); gl.uniform1i(PL.U.uCoarse, 4);
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, PA ? aurT.c : null); gl.uniform1i(PL.U.uAur, 6);
    // sunlight, white-balanced like an eye adapted to it: a red dwarf still reads warm, but ice stays white instead of cream
    const sc0 = star.color.map(c => c*.85 + .15), lum = .2126*sc0[0] + .7152*sc0[1] + .0722*sc0[2];
    const pts = planetPoints(), c2 = star.companion;
    const mu = moonUniforms(), ecl = eclipse * smoothstep(.3, .05, altitude());   // a solar eclipse darkens the day (seen from low)
    const sc = sc0.map(c => c * Math.pow(lum / Math.max(c, .05), .7) * (1 - ecl*.985));
    setU(PL, Object.assign(pu, du, camU, mu, { uSun: sunDir(), uSunCol: sc, uBandN: bandN, uBandC: GAL.band, uJit: jit, uCoarseOn: PC ? 1 : 0,
      uSunSize: sunSize(), uAurOn: PA ? 1 : 0,
      uL2D: pts.uS2D, uL2C: c2 ? Array.from(pts.uS2C).map(x => x * Math.min(.55, Math.sqrt(c2.L / star.L))) : [0, 0, 0] }));
    bindTerrain(PL);
    drawFull(); timer.end();
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, null);
    let src = target.c, srcW = target.w, srcH = target.h, direct = 0;
    if (taa){
      const D = prevCam ? V.sub(cam.P, prevCam) : [0, 0, 0], pb = prevBasis || b;
      const dst = hist[histI ^ 1], prev = hist[histI];
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.f); gl.viewport(0, 0, histW, histH);
      gl.useProgram(PS.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, target.c); gl.uniform1i(PS.U.uCur, 0);
      gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, prev.t); gl.uniform1i(PS.U.uHist, 5);
      setU(PS, { uLow: [target.w, target.h], uOut: [histW, histH], uJit: jit, uTan: [tanX, tanY], uFwd: b.dir, uRight: b.right, uUp: b.camUp,
                 uPFwd: pb.dir, uPRight: pb.right, uPUp: pb.camUp, uD: D, uValid: histValid ? 1 : 0 });
      drawFull();
      // unbind the low-res targets: textures left bound while attached to the next frame's framebuffer make ANGLE stall
      gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, null);
      histI ^= 1; histValid = true; prevCam = cam.P.slice(); prevBasis = b;
      src = dst.t; srcW = histW; srcH = histH; direct = 1;
    }
    // to the screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(P_blit.p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src); gl.uniform1i(P_blit.U.uTex, 0);
    // bloom reads the mip chain of this frame's image; mip filtering is switched on only for this draw
    if (BLOOM){ gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); }
    setU(P_blit, Object.assign(pts, { uTexSize: [srcW, srcH], uRes: [canvas.width, canvas.height], uBandN: bandN, uBandC: GAL.band, uTan: [tanX, tanY], uFwd: b.dir, uRight: b.right, uUp: b.camUp, uDirect: direct, uBloom: BLOOM ? .9 : 0, uEV: EV }));
    drawFull();
    if (BLOOM) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gpuMs = timer.poll();
  }
  // resolution controller: pixel cost ∝ scale², so scale by √(budget / cost)
  let lockScale = false, maxPix = 2.4e6, gpuBudget = 11;         // quality tier: ray-marched pixel cap, GPU-time budget
  function adapt(frameMs){
    if (!baked || lockScale) return;
    ftAvg = lerp(ftAvg, frameMs, .1);
    vsync = Math.min(lerp(vsync, Math.max(frameMs, 4), .02), Math.max(frameMs, 4) + 2);
    adaptT++; if (adaptT % 4) return;
    let ratio;
    if (gpuMs != null) ratio = Math.sqrt(gpuBudget / Math.max(gpuMs, .5));        // keep the ray-march within the quality tier's budget (11 ms by default)
    else { const target = Math.max(vsync, 16.7);
      ratio = ftAvg > target*1.18 ? Math.sqrt(target / ftAvg) : ftAvg < target*1.06 ? 1.03 : 1; }
    scale = clamp(scale * clamp(ratio, .93, 1.04), .32, 1);
  }
  function displayAltKm(){
    // near the ground use relief units (km of real-looking relief); far away use true distance
    const alt = altitude(), vex = HMAX * planet.radiusKm / RELIEF_KM, g = lerp(vex, 1, smoothstep(.015, .3, alt));
    return alt * planet.radiusKm / g;
  }
  // ── wildlife: flocks of birds over living worlds, drawn as silhouettes on the overlay at low altitude.
  // The flock lives in the planet's frame (the camera can fly past it); it wheels about a slowly drifting centre
  // and each bird wanders around that centre on its own slow orbit, flapping and gliding in turns.
  let flock = null, cloudOver = 0, precip = null, prevDir = null;
  // ── weather at the camera: rain or snow under thick cloud, in low flight. Temperature falls with latitude.
  function weather(){
    if (!planet || planet.vis.atmDen <= 0 || planet.type === 'gas' || planet.type === 'lava' || flyAnim) return { rain: 0, snow: 0 };
    const below = V.len(cam.P) < 1 + HMAX*1.05, u = up();
    const k = below ? smoothstep(.45, .8, cloudOver) * smoothstep(.02, .006, altitude()) * Math.min(1, planet.vis.atmDen) : 0;
    const T = planet.tempC + 12 - 48*Math.pow(Math.abs(u[1]), 1.5) - (ground - planet.vis.sea)*60;
    const wet = planet.type === 'terra' || planet.type === 'ocean' || planet.type === 'ice';
    return wet ? (T < 0 ? { rain: 0, snow: k } : { rain: k, snow: 0 }) : { rain: 0, snow: 0 };
  }
  // drops and flakes live in screen space with a depth; turning the view shifts them as if fixed in the world
  function drawWeather(ctx, dt, time){
    const w = weather(), amt = Math.max(w.rain, w.snow), W = canvas.clientWidth, H = canvas.clientHeight;
    if (amt < .02){ precip = null; prevDir = null; return; }
    const b = viewBasis(), snow = w.snow > w.rain;
    if (!precip || precip.snow !== snow){ precip = { snow, p: [] }; for (let i = 0; i < 700; i++) precip.p.push({ x: Math.random()*W, y: Math.random()*H, z: .15 + Math.random()*.85, s: Math.random()*TAU }); }
    let sx = 0, sy = 0;
    if (prevDir){ const s = project(V.add(cam.P, V.scale(prevDir, .05))); if (s && s[2] > 0){ sx = s[0] - W/2; sy = s[1] - H/2; } }
    prevDir = b.dir;
    if (Math.hypot(sx, sy) > W) sx = sy = 0;                         // a jump (teleport): no smear
    const n = Math.round(precip.p.length * amt), wind = Math.sin(time*.17)*.65 + .28;
    const fall = Math.max(.25, Math.cos(Math.asin(clamp(V.dot(b.dir, up()), -1, 1))));   // looking down, drops come at you rather than across
    // the overcast: a grey veil that mutes the colours under heavy rain or snow
    ctx.fillStyle = `rgba(${snow ? 200 : 120},${snow ? 205 : 128},${snow ? 212 : 140},${(.18*amt).toFixed(3)})`; ctx.fillRect(0, 0, W, H);
    ctx.lineCap = 'round';
    for (let i = 0; i < n; i++){
      const d = precip.p[i], iz = 1 / d.z;
      if (snow){
        d.x += (sx + (wind*55 + Math.sin(time*1.3 + d.s)*22) * iz * dt); d.y += sy + 60 * iz * dt * fall;
      } else { d.x += sx + wind*380*iz*dt; d.y += sy + 940*iz*dt*fall; }
      if (d.y > H + 20){ d.y -= H + 40; d.x = Math.random()*W; } if (d.y < -20) d.y += H + 40;
      if (d.x > W + 20) d.x -= W + 40; if (d.x < -20) d.x += W + 40;
      if (snow){ ctx.fillStyle = `rgba(240,244,250,${(.72*amt*(1.1 - d.z)).toFixed(3)})`; ctx.beginPath(); ctx.arc(d.x, d.y, 1.1 + 2.2*(1 - d.z), 0, TAU); ctx.fill(); }
      else { const L = Math.min(34, 5 + 7*iz) * fall; ctx.strokeStyle = `rgba(195,210,232,${(.14*amt*(1.15 - d.z)).toFixed(3)})`; ctx.lineWidth = .7 + (1 - d.z)*.7;
        ctx.beginPath(); ctx.moveTo(d.x, d.y); ctx.lineTo(d.x - wind*L*.55, d.y - L); ctx.stroke(); }
    }
  }
  function project(p){
    const x = VP[0]*p[0]+VP[4]*p[1]+VP[8]*p[2]+VP[12], y = VP[1]*p[0]+VP[5]*p[1]+VP[9]*p[2]+VP[13], w = VP[3]*p[0]+VP[7]*p[1]+VP[11]*p[2]+VP[15];
    if (w <= 1e-7) return null; return [(x/w*.5 + .5)*canvas.clientWidth, (.5 - y/w*.5)*canvas.clientHeight, w];
  }
  function spawnFlock(alt){
    const b = viewBasis(), r = Math.random, d = alt*(5 + r()*7), side = (r() - .5)*alt*6;
    const c = V.add(V.add(cam.P, V.scale(cam.H, d)), V.scale(b.right, side));
    const n = 14 + Math.floor(r()*26), birds = [];
    for (let i = 0; i < n; i++) birds.push({ a: r()*TAU, b: r()*TAU, f1: .25 + r()*.35, f2: .2 + r()*.3, rx: .5 + r(), rz: .5 + r(), ry: .15 + r()*.25,
                                             ph: r()*TAU, flap: 5 + r()*3, glide: r()*TAU, sz: .8 + r()*.45 });
    const heading = V.norm(V.add(V.scale(b.right, r() < .5 ? -1 : 1), V.scale(cam.H, (r() - .5)*.8)));
    flock = { c: V.scale(V.norm(c), 1 + ground*HMAX + alt*(.5 + r()*.9)), h: heading, scale: alt*(.5 + r()*.7), birds, t: 0, alt0: alt, turn: (r() - .5)*.25 };
  }
  // ── eruptions on lava worlds: a few vents on the highest peaks, each erupting in bouts. Glowing bombs fly on ballistic
  // arcs (stateless: each one's age comes from the clock), a dark ash column rises and leans downwind, and the vent glows.
  // Drawn on the overlay (no shader cost); hidden behind the planet's limb.
  let vents = null;
  function findVents(){
    const r = mulberry32((planet.seed ^ 0x3c6ef372) >>> 0), cand = findSpots(.1, 9, 1.3, 400, planet.seed & 1023).sort((a, b) => b.h - a.h), out = [];
    for (const c of cand){ if (out.length >= 5) break; if (out.every(v => V.dot(v.d, c.d) < .94)) out.push(c); }
    return { p: planet, list: out.map(c => { const [N, E] = northEast(c.d), wa = r()*TAU;
      return { d: c.d, base: V.scale(c.d, 1 + Math.max(c.h, planet.vis.sea)*HMAX), N, E, per: 25 + r()*40, on: .45 + r()*.35, ph: r()*100,
               wind: V.add(V.scale(N, Math.cos(wa)), V.scale(E, Math.sin(wa))), k: .6 + r()*.6, seed: Math.floor(r()*1e6) }; }) };
  }
  function hidden(p){ const d = V.sub(p, cam.P), dd = V.dot(d, d), t = clamp(-V.dot(cam.P, d)/dd, 0, 1);
    return t < .995 && V.len(V.add(cam.P, V.scale(d, t))) < 1 + planet.vis.sea*HMAX*.98; }
  function drawEruptions(ctx, time){
    if (!planet || planet.type !== 'lava' || !baked || !VP || flyAnim) return;
    if (!vents || vents.p !== planet) vents = findVents();
    const KM = HMAX / RELIEF_KM, focal = canvas.clientHeight / (2*Math.tan(FOV/2)), W = canvas.clientWidth, H = canvas.clientHeight;
    const day = smoothstep(-.1, .3, V.dot(sunDir(), up())), sd = sunDir();
    for (const v of vents.list){
      const cyc = ((time + v.ph) / v.per) % 1, act = v.force ? 1 : smoothstep(0, .06, cyc) * smoothstep(v.on, v.on - .08, cyc);   // force: tests
      const sv = project(v.base); if (!sv || hidden(v.base)) continue;
      if (sv[0] < -W*.5 || sv[0] > W*1.5 || sv[1] < -H*.5 || sv[1] > H*1.5) continue;
      const px = KM*focal/sv[2];                                                   // pixels per km at the vent
      const lit = .35 + .65*Math.max(0, V.dot(v.d, sd));                          // sunlit side of the ash
      // the vent's glow: always a little (a lava lake in the crater), much brighter in eruption
      const gr = Math.max(2, px*(.8 + 1.4*act)), ga = (.25 + .75*act) * (1 - .45*day);
      ctx.globalCompositeOperation = 'lighter';
      let g = ctx.createRadialGradient(sv[0], sv[1], 0, sv[0], sv[1], gr*2.2);
      g.addColorStop(0, `rgba(255,190,90,${ga.toFixed(3)})`); g.addColorStop(.2, `rgba(255,90,20,${(ga*.4).toFixed(3)})`); g.addColorStop(1, 'rgba(120,20,0,0)');
      ctx.fillStyle = g; ctx.fillRect(sv[0] - gr*2.2, sv[1] - gr*2.2, gr*4.4, gr*4.4);
      if (act < .01 || px < .15) { ctx.globalCompositeOperation = 'source-over'; continue; }
      // ash column: puffs rising ~8 km, swelling and drifting downwind, drawn back to front (oldest, highest first)
      ctx.globalCompositeOperation = 'source-over';
      const NP = 44, rj = mulberry32(v.seed ^ 77);
      for (let i = NP - 1; i >= 0; i--){
        const jx = rj() - .5, jy = rj() - .5, T = 16, a = ((time + i*T/NP + v.ph) % T) / T, hgt = 10*v.k*Math.pow(a, .8), drift = 6*a*a*v.k;
        const side = V.add(V.scale(v.N, jx), V.scale(v.E, jy)), spread = (.4 + 2.2*a)*v.k;
        const p = V.add(v.base, V.add(V.add(V.scale(v.d, hgt*KM), V.scale(v.wind, drift*KM)), V.scale(side, spread*KM)));
        const s = project(p); if (!s) continue;
        const rad = (.5 + 1.7*a) * v.k * KM*focal/s[2], al = act * smoothstep(0, .06, a) * Math.pow(1 - a, 1.5) * .42;
        if (rad < .4 || al < .01) continue;
        const c0 = Math.round(40 + 70*lit*day), c1 = Math.round(c0*.92);
        g = ctx.createRadialGradient(s[0], s[1], 0, s[0], s[1], rad);
        g.addColorStop(0, `rgba(${c0},${c1},${c1 - 4},${al.toFixed(3)})`); g.addColorStop(1, `rgba(${c0},${c1},${c1 - 4},0)`);
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(s[0], s[1], rad, 0, TAU); ctx.fill();
        // the bottom of the column glows from the fire beneath
        if (a < .3){ ctx.globalCompositeOperation = 'lighter'; const ga2 = act*(1 - a/.3)*.35*(1 - .5*day);
          g = ctx.createRadialGradient(s[0], s[1], 0, s[0], s[1], rad); g.addColorStop(0, `rgba(255,110,30,${ga2.toFixed(3)})`); g.addColorStop(1, 'rgba(255,60,0,0)');
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(s[0], s[1], rad, 0, TAU); ctx.fill(); ctx.globalCompositeOperation = 'source-over'; }
      }
      // lava bombs: ballistic arcs up to ~2.5 km, cooling from yellow-white to dull red as they fly
      ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
      const r = mulberry32(v.seed), NB = 90;
      for (let i = 0; i < NB; i++){
        const vu = (.5 + r()*.5) * v.k, az = r()*TAU, vt = r()*.35*v.k, T = 2.2*vu, ph = r();
        const a = ((time / (3.2*v.k) + ph) % 1) * 1.15; if (a > 1) continue;                   // a gap so they don't all fly at once
        const tt = a*T, up_ = (vu*tt - .5*tt*tt/1.1)*2.4, hor = vt*tt*2.4;                      // km
        if (up_ < -.05) continue;
        const dir = V.add(V.scale(v.N, Math.cos(az)), V.scale(v.E, Math.sin(az)));
        const p = V.add(v.base, V.add(V.scale(v.d, up_*KM), V.scale(dir, hor*KM)));
        const s = project(p); if (!s) continue;
        const heat = 1 - a, sz = Math.max(.7, .05*KM*focal/s[2]*v.k*(.6 + r()));
        // a short streak back along its path (motion blur)
        const p2 = V.add(v.base, V.add(V.scale(v.d, (up_ - (vu - tt/1.1)*.06*2.4)*KM), V.scale(dir, (hor - vt*.06*2.4)*KM))), s2 = project(p2) || s;
        ctx.strokeStyle = `rgba(255,${Math.round(90 + 150*heat*heat)},${Math.round(40*heat*heat*heat)},${(act*(.35 + .65*heat)).toFixed(3)})`;
        ctx.lineWidth = sz; ctx.beginPath(); ctx.moveTo(s2[0], s2[1]); ctx.lineTo(s[0] + .01, s[1]); ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  // ── meteors in the night sky of worlds with air: a few sporadic ones, and on some worlds a shower whose streaks all run
  // away from one radiant among the stars. Directions are fixed to the stars (the planet's frame), hidden below the
  // horizon, dimmed by cloud and twilight. Now and then a bright green-tinged fireball.
  let meteors = [], shower = null;
  function drawMeteors(ctx, dt, time){
    if (!planet || planet.vis.atmDen <= 0 || planet.type === 'gas' || !VP || flyAnim){ meteors = []; return; }
    if (!shower || shower.p !== planet){ const r = mulberry32((planet.seed ^ 0x1f83d9ab) >>> 0);
      shower = { p: planet, rate: r() < .45 ? 1.2 + r()*1.8 : 0, rad: V.norm([r() - .5, r() - .3, r() - .5]) }; meteors = []; }
    const u = up(), night = smoothstep(-.06, -.2, V.dot(sunDir(), u)), clear = 1 - smoothstep(.35, .8, cloudOver);
    const see = night * clear * smoothstep(.08, .02, altitude()) * Math.min(1, planet.vis.atmDen*1.5);
    if (see < .02){ meteors = []; return; }
    const R = Math.random;
    // spawn: Poisson, sporadic .12/s plus the shower (only while its radiant is up)
    const radUp = smoothstep(-.1, .2, V.dot(shower.rad, u)), rate = .12 + shower.rate*radUp;
    if (R() < rate*dt){
      const fromRad = shower.rate > 0 && R() < shower.rate*radUp/rate;
      let d0, dir;
      if (fromRad){ const off = V.norm(V.add(shower.rad, V.scale(V.norm([R() - .5, R() - .5, R() - .5]), .2 + R()*.9)));
        d0 = off; dir = V.norm(V.sub(off, V.scale(shower.rad, V.dot(off, shower.rad)))); }
      else { d0 = V.norm(V.add(u, V.scale(V.norm([R() - .5, R() - .5, R() - .5]), .4 + R()*1.4))); const q = V.norm([R() - .5, R() - .5, R() - .5]); dir = V.norm(V.sub(q, V.scale(d0, V.dot(q, d0)))); }
      const fire = R() < .06;
      meteors.push({ d0, dir, t: 0, dur: (fire ? .9 : .25) + R()*.5, len: (.08 + R()*.25) * (fire ? 1.6 : 1), b: fire ? 1 : .35 + R()*.5, fire });
    }
    ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
    for (const m of meteors){
      m.t += dt; const k = m.t / m.dur; if (k > 1) continue;
      const at = a => V.norm(V.add(m.d0, V.scale(m.dir, m.len*a)));
      const hd = at(k), tl = at(Math.max(0, k - .35));
      const hu = V.dot(hd, u); if (hu < .02) continue;
      const s1 = project(V.add(cam.P, V.scale(hd, .01))), s0 = project(V.add(cam.P, V.scale(tl, .01))); if (!s1 || !s0) continue;
      const fl = Math.sin(Math.PI*k) * (.8 + .2*Math.sin(m.t*60)), al = m.b * fl * see * smoothstep(.02, .12, hu);
      const g = ctx.createLinearGradient(s0[0], s0[1], s1[0], s1[1]);
      const hc = m.fire ? '200,255,210' : '235,240,255';
      g.addColorStop(0, `rgba(${hc},0)`); g.addColorStop(1, `rgba(${hc},${Math.min(1, al).toFixed(3)})`);
      ctx.strokeStyle = g; ctx.lineWidth = m.fire ? 2.6 : 1.3; ctx.beginPath(); ctx.moveTo(s0[0], s0[1]); ctx.lineTo(s1[0], s1[1]); ctx.stroke();
      if (m.fire){ const gr = ctx.createRadialGradient(s1[0], s1[1], 0, s1[0], s1[1], 10); gr.addColorStop(0, `rgba(220,255,225,${(al*.8).toFixed(3)})`); gr.addColorStop(1, 'rgba(120,255,160,0)');
        ctx.fillStyle = gr; ctx.fillRect(s1[0] - 10, s1[1] - 10, 20, 20); }
    }
    ctx.globalCompositeOperation = 'source-over';
    meteors = meteors.filter(m => m.t < m.dur);
  }
  // near-field 3D-feel vertical props (trees, boulders, alien spires, microbial mounds, walking aliens) anchored around the camera
  let nearProps = null;
  function buildNearProps(){
    const c = up(), R = V.norm(V.cross(cam.H, c)), H = V.cross(c, R), items = [];
    const r = mulberry32(hashInt(planet.seed, Math.round(c[0]*1e4), Math.round(c[2]*1e4)));
    const wet = planet.type === 'terra' || planet.type === 'ocean';
    const live = wet && planet.life >= 2, civ = wet && planet.life === 3, mic = planet.life === 1;
    const count = grav.on ? 46 : 32;
    for (let i = 0; i < count; i++){
      const ang = r()*TAU, dist = 0.00035 + Math.pow(r(), .85) * 0.0022;
      const p = V.norm(V.add(c, V.add(V.scale(R, Math.cos(ang)*dist), V.scale(H, Math.sin(ang)*dist))));
      const roll = r();
      let kind = 'rock';
      if (civ && roll < .16) kind = 'alien';
      else if (civ && roll < .26) kind = 'spire';
      else if (live && roll < .62) kind = 'tree';
      else if (mic && roll < .48) kind = 'microbe';
      else if (planet.type === 'ice' && roll < .45) kind = 'crystal';
      else if (live && roll < .78) kind = 'grass';
      items.push({ d: p, kind, s: .55 + r()*1.15, ph: r()*TAU, hue: r(), speed: .00008 + r()*.00012, turn: (r() - .5)*1.2 });
    }
    nearProps = { center: c, items };
  }
  function drawNearProps(ctx, dt, time){
    if (!planet || planet.type === 'gas' || !VP || flyAnim) { nearProps = null; return; }
    const alt = altitude();
    if (alt > .001 || isWaterUnder()) return;
    const u = up();
    if (!nearProps || V.len(V.sub(nearProps.center, u)) > .0022) buildNearProps();
    const fade = smoothstep(.001, .00032, alt) * (grav.on ? 1 : .78);
    if (fade < .03) return;
    const focal = canvas.clientHeight / (2*Math.tan(FOV/2));
    const sunUp = V.dot(sunDir(), u), day = clamp(smoothstep(-.18, .35, sunUp), .18, 1);
    const colVeg = planet.vis.col[7] || planet.vis.col[3] || [.15,.3,.15];
    const colAcc = planet.vis.col[3] || [.3,.5,.3];
    const colRock = planet.vis.col[4] || [.38,.34,.3];
    const gr = 1 + ground*HMAX;
    const list = [];
    for (const it of nearProps.items){
      if (it.kind === 'alien'){
        const w = V.norm(V.cross(it.d, [0,1,0]));
        const dir = V.add(V.scale(w, Math.sin(time*.25 + it.ph)), V.scale(V.cross(it.d, w), Math.cos(time*.25 + it.ph)));
        it.d = V.norm(V.add(it.d, V.scale(dir, it.speed * dt)));
      }
      const base = V.scale(it.d, gr);
      const s = project(base); if (!s || s[2] <= 0 || s[0] < -80 || s[0] > canvas.clientWidth + 80) continue;
      list.push({ it, s, base });
    }
    list.sort((a, b) => b.s[2] - a.s[2]);
    const rgb = (c, m = 1) => `rgb(${Math.round(clamp(c[0]*m*day*255,0,255))},${Math.round(clamp(c[1]*m*day*255,0,255))},${Math.round(clamp(c[2]*m*day*255,0,255))})`;
    ctx.save(); ctx.globalAlpha = fade;
    for (const { it, s, base } of list){
      const px = (0.00018 * it.s / s[2]) * focal;
      if (px < 1.5 || px > 240) continue;
      const sway = Math.sin(time*1.4 + it.ph) * px * .06;
      const x = s[0], y = s[1];
      if (it.kind === 'tree'){
        // ground shadow
        ctx.fillStyle = 'rgba(0,0,0,.22)'; ctx.beginPath(); ctx.ellipse(x + px*.16, y, px*.52, px*.14, 0, 0, TAU); ctx.fill();
        // trunk
        ctx.strokeStyle = rgb(colRock, .55); ctx.lineWidth = Math.max(1.2, px*.11);
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + sway*.4, y - px*.62); ctx.stroke();
        // layered alien canopy
        ctx.fillStyle = rgb(colVeg, 1.05); ctx.beginPath(); ctx.ellipse(x + sway, y - px*.78, px*.48, px*.34, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = rgb(it.hue > .78 ? colAcc : colVeg, 1.45); ctx.beginPath(); ctx.ellipse(x - px*.1 + sway, y - px*.92, px*.34, px*.22, 0, 0, TAU); ctx.fill();
      } else if (it.kind === 'rock'){
        ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.beginPath(); ctx.ellipse(x + px*.14, y, px*.42, px*.11, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = rgb(colRock, .88 + .35*it.hue);
        ctx.beginPath(); ctx.moveTo(x - px*.34, y); ctx.lineTo(x - px*.2, y - px*.32); ctx.lineTo(x + px*.08, y - px*.42); ctx.lineTo(x + px*.34, y - px*.18); ctx.lineTo(x + px*.38, y); ctx.closePath(); ctx.fill();
        ctx.fillStyle = rgb(colRock, 1.35);
        ctx.beginPath(); ctx.moveTo(x - px*.2, y - px*.32); ctx.lineTo(x + px*.08, y - px*.42); ctx.lineTo(x + px*.02, y - px*.16); ctx.closePath(); ctx.fill();
      } else if (it.kind === 'crystal'){
        ctx.fillStyle = 'rgba(180,225,255,.72)';
        ctx.beginPath(); ctx.moveTo(x - px*.14, y); ctx.lineTo(x + sway*.3, y - px*.85); ctx.lineTo(x + px*.18, y); ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(235,248,255,.85)';
        ctx.beginPath(); ctx.moveTo(x + px*.1, y); ctx.lineTo(x + px*.26, y - px*.52); ctx.lineTo(x + px*.32, y); ctx.closePath(); ctx.fill();
      } else if (it.kind === 'microbe'){
        // subtle vertical glowing spore stalks (no flat floating oval duplicating the shader's colonies)
        ctx.strokeStyle = it.hue < .5 ? 'rgba(62,224,198,.72)' : 'rgba(238,162,74,.72)';
        ctx.lineWidth = Math.max(1.1, px*.045);
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + sway*.5, y - px*.28); ctx.stroke();
        ctx.fillStyle = 'rgba(255,244,186,.86)';
        ctx.beginPath(); ctx.arc(x + sway*.5, y - px*.3, Math.max(1.2, px*.055), 0, TAU); ctx.fill();
      } else if (it.kind === 'spire'){
        ctx.fillStyle = 'rgba(0,0,0,.22)'; ctx.beginPath(); ctx.ellipse(x + px*.2, y, px*.34, px*.09, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = rgb(colRock, 1.05);
        ctx.beginPath(); ctx.moveTo(x - px*.2, y); ctx.lineTo(x, y - px*1.45); ctx.lineTo(x + px*.2, y); ctx.closePath(); ctx.fill();
        ctx.fillStyle = `rgba(120,235,255,${(.75*day + .25).toFixed(2)})`;
        ctx.beginPath(); ctx.arc(x, y - px*1.45, Math.max(1.2, px*.08), 0, TAU); ctx.fill();
      } else if (it.kind === 'alien'){
        const hop = Math.abs(Math.sin(time*4.5 + it.ph)) * px * .07;
        const step = Math.sin(time*4.5 + it.ph) * px * .06;
        ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.beginPath(); ctx.ellipse(x, y, px*.18, px*.05, 0, 0, TAU); ctx.fill();
        // slender stride legs
        ctx.strokeStyle = 'rgba(30,36,48,.85)'; ctx.lineWidth = Math.max(1, px*.035);
        ctx.beginPath(); ctx.moveTo(x - px*.04, y - px*.14); ctx.lineTo(x - px*.05 + step, y); ctx.moveTo(x + px*.04, y - px*.14); ctx.lineTo(x + px*.05 - step, y); ctx.stroke();
        // mantled body + glowing visor head
        ctx.fillStyle = it.hue > .5 ? 'rgba(228,238,248,.92)' : 'rgba(92,226,218,.9)';
        ctx.beginPath(); ctx.ellipse(x, y - px*.28 - hop, px*.11, px*.19, 0, 0, TAU); ctx.fill();
        ctx.beginPath(); ctx.arc(x, y - px*.54 - hop, Math.max(1.6, px*.095), 0, TAU); ctx.fill();
        ctx.fillStyle = it.hue > .5 ? 'rgba(86,238,255,.95)' : 'rgba(255,212,118,.95)';
        ctx.beginPath(); ctx.arc(x + px*.025, y - px*.55 - hop, Math.max(.8, px*.035), 0, TAU); ctx.fill();
      } else { // grass tufts
        ctx.strokeStyle = rgb(colAcc, 1.25); ctx.lineWidth = Math.max(1, px*.04);
        ctx.beginPath();
        ctx.moveTo(x - px*.08, y); ctx.lineTo(x - px*.16 + sway, y - px*.28);
        ctx.moveTo(x, y); ctx.lineTo(x + sway, y - px*.36);
        ctx.moveTo(x + px*.08, y); ctx.lineTo(x + px*.16 + sway, y - px*.25);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  function drawFlightHUD(ctx){
    if (!planet || document.body.classList.contains('photo') || flyAnim) return;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    // subtle top-centre heading compass with sun marker
    const u = up(), [N, E] = northEast(u);
    const head = Math.atan2(V.dot(cam.H, E), V.dot(cam.H, N));
    const cw = Math.min(260, W * .42), cx = (W - cw) / 2, cy = 22;
    ctx.save();
    ctx.strokeStyle = 'rgba(180,210,255,.26)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + cw, cy); ctx.stroke();
    ctx.fillStyle = 'rgba(225,235,250,.7)'; ctx.font = '10px "Malgun Gothic", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    const dirs = [['N',0],['E',Math.PI/2],['S',Math.PI],['W',-Math.PI/2]];
    for (const [lbl, a] of dirs){
      let d = a - head; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
      if (Math.abs(d) > 1.25) continue;
      const x = W/2 + (d / 1.25) * (cw/2);
      ctx.fillText(lbl, x, cy - 3);
      ctx.beginPath(); ctx.moveTo(x, cy); ctx.lineTo(x, cy + 4); ctx.stroke();
    }
    // sun direction tick
    const sd = sunDir(), sh = Math.atan2(V.dot(sd, E), V.dot(sd, N));
    let ds = sh - head; while (ds > Math.PI) ds -= TAU; while (ds < -Math.PI) ds += TAU;
    if (Math.abs(ds) <= 1.25){
      const sx = W/2 + (ds / 1.25) * (cw/2);
      ctx.fillStyle = 'rgba(255,214,132,.9)'; ctx.beginPath(); ctx.arc(sx, cy, 3, 0, TAU); ctx.fill();
    }
    // gravity jump-height gauge on the left edge when in gravity mode
    if (grav.on){
      const gVal = Math.max(.02, planet.gravity || 1), maxH = Math.max(1.2, (V_JUMP*V_JUMP)/(2*gVal*G_EARTH) * 1.15);
      const gh = 110, gx = 24, gy = H/2 - gh/2;
      ctx.fillStyle = 'rgba(8,12,22,.48)'; ctx.fillRect(gx - 3, gy - 4, 14, gh + 8);
      ctx.strokeStyle = 'rgba(160,195,255,.35)'; ctx.strokeRect(gx - 3, gy - 4, 14, gh + 8);
      const frac = clamp(grav.y / maxH, 0, 1);
      ctx.fillStyle = grav.inWater ? 'rgba(90,210,255,.85)' : 'rgba(140,235,175,.88)';
      ctx.fillRect(gx, gy + gh*(1 - frac), 8, gh*frac);
      ctx.fillStyle = 'rgba(230,240,255,.78)'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(`${grav.y.toFixed(1)}m`, gx + 16, gy + gh*(1 - frac));
      // fast-fall wind vignette
      if (grav.vy < -5){
        const k = clamp((-grav.vy - 5)/16, 0, .45);
        const vg = ctx.createRadialGradient(W/2, H/2, Math.min(W, H)*.25, W/2, H/2, Math.max(W, H)*.65);
        vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, `rgba(180,215,255,${k.toFixed(3)})`);
        ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
      }
    }
    ctx.restore();
  }
  function drawWildlife(ctx, dt, time){
    drawMeteors(ctx, dt, time);
    drawEruptions(ctx, time);
    drawWeather(ctx, dt, time);
    drawNearProps(ctx, dt, time);
    drawFlightHUD(ctx);
    if (weather().rain > .5) { flock = null; return; }               // birds shelter from heavy rain
    if (!planet || planet.life < 2 || !VP || planet.vis.atmDen <= 0) { flock = null; return; }
    const alt = altitude(), u = up(), sunUp = V.dot(sunDir(), u);
    if (alt > .006 || sunUp < -.05 || flyAnim){ flock = null; return; }
    if (!flock || V.len(V.sub(flock.c, cam.P)) > Math.max(alt, flock.alt0)*28 || alt > flock.alt0*4 || alt < flock.alt0/4){ spawnFlock(alt); }
    const f = flock; f.t += dt;
    // centre drifts along a gently curving path tangent to the surface
    const fu = V.norm(f.c); f.h = V.norm(V.rot(V.sub(f.h, V.scale(fu, V.dot(f.h, fu))), fu, f.turn*dt*Math.sin(f.t*.13)));
    // alarm: when the camera comes close the flock wheels away from it, faster, climbing, spread out, flapping hard
    const dc = V.len(V.sub(f.c, cam.P)), near = dc < f.scale*2.4;
    f.alarm = lerp(f.alarm || 0, near ? 1 : 0, 1 - Math.exp(-dt*(near ? 3 : .35)));
    if (f.alarm > .02){ let aw = V.sub(f.c, cam.P); aw = V.sub(aw, V.scale(fu, V.dot(aw, fu)));
      if (V.len(aw) > 1e-9) f.h = V.norm(V.lerp(f.h, V.norm(aw), Math.min(1, dt*2.5*f.alarm)));
      f.c = V.add(f.c, V.scale(fu, f.scale*.25*dt*f.alarm)); }
    f.c = V.add(f.c, V.scale(f.h, f.scale*.55*dt*(1 + 2.2*f.alarm)));
    const side = V.norm(V.cross(f.h, fu)), spread = 1 + .7*f.alarm;
    const fade = smoothstep(0, 2, f.t) * smoothstep(.006, .004, alt) * smoothstep(-.05, .05, sunUp);
    const focal = canvas.clientHeight / (2*Math.tan(FOV/2));
    const day = smoothstep(-.05, .3, sunUp);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const bd of f.birds){
      const ox = Math.sin(time*bd.f1 + bd.a)*bd.rx, oz = Math.cos(time*bd.f2 + bd.b)*bd.rz, oy = Math.sin(time*(bd.f1 + bd.f2)*.7 + bd.ph)*bd.ry;
      const p = V.add(f.c, V.scale(V.add(V.add(V.scale(f.h, ox*f.scale), V.scale(side, oz*f.scale)), V.scale(fu, oy*f.scale)), spread));
      const s = project(p); if (!s) continue;
      const span = f.scale*.035*bd.sz / s[2] * focal; if (span < .6) continue;
      if (s[0] < -20 || s[1] < -20 || s[0] > innerWidth + 20 || s[1] > innerHeight + 20) continue;
      // flap for a while, then glide with wings held level
      const gl8 = smoothstep(.2, .6, Math.sin(time*.45 + bd.glide)) * (1 - f.alarm), wing = Math.sin(time*bd.flap*(1 + .7*f.alarm) + bd.ph) * (1 - gl8) * .5 + gl8*.08;
      const w = Math.max(.9, span), lw = Math.max(.8, Math.min(2.2, span*.12));
      ctx.strokeStyle = `rgba(${Math.round(18 + 30*day)},${Math.round(18 + 26*day)},${Math.round(24 + 24*day)},${(.82*fade).toFixed(3)})`;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(s[0] - w, s[1] - wing*w); ctx.quadraticCurveTo(s[0] - w*.45, s[1] - wing*w*.2 - w*.12, s[0], s[1]);
      ctx.quadraticCurveTo(s[0] + w*.45, s[1] - wing*w*.2 - w*.12, s[0] + w, s[1] - wing*w);
      ctx.stroke();
    }
  }
  // levels for the ambient sound: birdsong by day and crickets by night over living land, surf near water, in low flight
  function ambience(){
    if (!planet || flyAnim) return null;
    const low = smoothstep(.006, .0012, altitude()), se = V.dot(sunDir(), up()), alive = planet.life >= 2 && planet.vis.atmDen > 0;
    const wet = planet.type === 'terra' || planet.type === 'ocean', overW = wet && ground <= planet.vis.sea + .002;
    const wx = weather();
    return { rain: wx.rain * .9, birds: alive ? low * smoothstep(-.03, .15, se) * (overW ? .25 : 1) * (1 - wx.rain) : 0,
             crickets: alive && !overW ? low * smoothstep(-.02, -.15, se) : 0,
             surf: wet ? low * (overW ? 1 : .3) : 0 };
  }
  // spots on the baked terrain (tour, tests): directions whose base height is h0..h1 above sea level, within maxLat (rad).
  // Reads the cubemap back (a one-off GPU stall), so never per frame.
  function findSpots(h0, h1, maxLat = 1.2, n = 1, seed = 1){
    if (!baked) return [];
    const S = BAKE_SIZE, step = 6, buf = new Float32Array(S*S*4), out = [], sea = planet.vis.sea;
    gl.bindFramebuffer(gl.FRAMEBUFFER, cube.f);
    for (let f = 0; f < 6; f++){
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, cube.a, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, null, 0);
      gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, S, S, gl.RGBA, gl.FLOAT, buf);
      for (let y = 0; y < S; y += step) for (let x = 0; x < S; x += step){
        const h = buf[(y*S + x)*4]; if (h - sea < h0 || h - sea > h1) continue;
        const sc = (x + .5)/S*2 - 1, tc = (y + .5)/S*2 - 1;
        const d = V.norm(f === 0 ? [1, -tc, -sc] : f === 1 ? [-1, -tc, sc] : f === 2 ? [sc, 1, tc] : f === 3 ? [sc, -1, -tc] : f === 4 ? [sc, -tc, 1] : [-sc, -tc, -1]);
        if (Math.abs(Math.asin(d[1])) <= maxLat) out.push({ d, h });
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const r = mulberry32(seed); for (let i = out.length - 1; i > 0; i--){ const j = Math.floor(r()*(i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out.slice(0, n);
  }
  // jump straight to a spot (tour, tests): alt above the ground there, looking along the surface
  function placeAt(spot, alt = .003, pitch = -.2){
    intro = null; flyAnim = null; altGoal = null; vel = [0,0,0]; spin = [0,0]; cruise = false; grav.on = false;
    ground = Math.max(spot.h, planet.vis.sea); cam.P = V.scale(spot.d, 1 + ground*HMAX + alt); groundFresh = false;
    orthonormalize(); cam.pitch = pitch; cam.autoPitch = false; histValid = false;
  }
  function stats(){
    const u = up(), lat = Math.asin(clamp(u[1], -1, 1)) * 180/Math.PI, lon = Math.atan2(u[2], u[0]) * 180/Math.PI;
    const sun = sunDir(), elev = Math.asin(clamp(V.dot(sun, u), -1, 1)) * 180/Math.PI;
    const gVal = Math.max(.02, planet.gravity || 1);
    return { altKm: displayAltKm(), lat, lon, sunElev: elev, scale: Math.min(scale, Math.min(1, Math.sqrt(maxPix / (canvas.width*canvas.height)))),
             cruise, flying: !!flyAnim, gpuMs, bakeMs, baked, timer: timer.supported, cubeBits: cube.bits, taa: TAA_OK, low: target ? [target.w, target.h] : null,
             grav: { on: grav.on, y: grav.y, vy: grav.vy, g: gVal, ms2: gVal*G_EARTH, grounded: grav.grounded, inWater: grav.inWater, lastAir: grav.lastAir, peakH: grav.peakH,
                     expAir: 2*V_JUMP/(gVal*G_EARTH), expPeak: (V_JUMP*V_JUMP)/(2*gVal*G_EARTH) } };
  }
  // the current view, for shareable links: altitude above the unit sphere, position, pitch, heading, time of day
  function view(){ const u = up(), [N, E] = northEast(u), s = stats();
    return { alt: V.len(cam.P) - 1, lat: s.lat, lon: s.lon, pitch: cam.pitch, head: Math.atan2(V.dot(cam.H, E), V.dot(cam.H, N)), sunAng }; }
  // set the time of day so the sun stands closest to elev degrees here (tour)
  function sunTo(elev){ const u = up(), b = sunAng; let best = b, bd = 1e9;
    for (let d = 0; d < TAU; d += .003){ sunAng = b + d; const e = Math.asin(clamp(V.dot(sunDir(), u), -1, 1)) * 180/Math.PI; if (Math.abs(e - elev) < bd){ bd = Math.abs(e - elev); best = sunAng; } }
    sunAng = best; histValid = false; }
  // jump straight to a point of interest so players never wander empty plains blindly
  function goToPoi(kind){
    if (!baked || !planet || planet.type === 'gas') return null;
    const sd = (kind === 'town' ? 11 : kind === 'coast' ? 23 : kind === 'peak' ? 37 : 53) + (planet.seed & 255);
    let spot = null, alt = .00045, pitch = -.16;
    if (kind === 'coast') { spot = findSpots(.0006, .008, .9, 1, sd)[0]; alt = .0008; pitch = -.18; }
    else if (kind === 'peak') { spot = findSpots(.08, .6, 1.0, 1, sd)[0] || findSpots(.03, .6, 1.1, 1, sd)[0]; alt = .0014; pitch = -.2; }
    else if (kind === 'town') { spot = findSpots(.003, .035, .62, 1, sd)[0] || findSpots(.001, .08, .9, 1, sd)[0]; alt = .00045; pitch = -.16; }
    else if (kind === 'herd') { spot = findSpots(.004, .055, .75, 1, sd)[0] || findSpots(.001, .08, .9, 1, sd)[0]; alt = .0004; pitch = -.15; }
    else { spot = findSpots(.01, .15, .95, 1, sd)[0] || { d: up(), h: ground }; alt = .0004; pitch = -.15; }
    if (!spot) return null;
    placeAt(spot, alt, pitch); sunTo(28); nearProps = null;
    return spot;
  }
  return { get fovDeg(){ return FOV*180/Math.PI; }, set fovDeg(v){ FOV = clamp(v, 20, 100)*Math.PI/180; histValid = false; }, get ev(){ return EV; }, set ev(v){ EV = clamp(v, -3, 3); },
           weather, get shower(){ return shower; }, get meteors(){ return meteors.length; }, get vents(){ return vents && vents.p === planet ? vents.list : null; }, get cloudOver(){ return cloudOver; }, view, sunTo, get upDir(){ return up(); }, set maxPix(v){ maxPix = v; }, set gpuBudget(v){ gpuBudget = v; }, setCruise(v){ cruise = !!v; },
           init, enter, update, render, drawWildlife, ambience, findSpots, placeAt, goToPoi, drag, release, wheel, diveTo, adapt, stats, prepare, ready: () => !!(planetProg(planet || { vis: { type: TYPE_ID.terra }, type: 'terra', life: 2 }).poll() && P_probe.poll() && P_bake.poll() && P_resolve.poll()),
           get planet(){ return planet; }, get star(){ return star; },
           toggleCruise(){ cruise = !cruise; return cruise; }, get cruise(){ return cruise; },
           toggleGravity(){ return setGravity(!grav.on); }, setGravity, jump, get gravOn(){ return grav.on; },
           get daySpeed(){ return daySpeed; }, set daySpeed(v){ daySpeed = v; },
           get scale(){ return scale; }, set scale(v){ scale = v; }, set lockScale(v){ lockScale = v; }, get sunAng(){ return sunAng; }, set sunAng(v){ sunAng = v; },
           altitude, setAltitude,
           // turn the view toward a direction (tour, tests); moonDir(i) = direction of moon i from the camera
           lookAt(d){ const u = up(), h = V.sub(d, V.scale(u, V.dot(d, u))); if (V.len(h) > 1e-6) cam.H = V.norm(h); cam.pitch = clamp(Math.asin(clamp(V.dot(d, u), -1, 1)), -1.55, 1.3); cam.autoPitch = false; spin = [0,0]; },
           // advance the clock to a time when moon i stands 12-35 deg up (at night and more than half lit, or by day) and look at it; false if it never does
           aimMoon(i, night = true){ const m = moons[i]; if (!m) return false; const b = sunAng, u = up();
             for (let d = 0; d < TAU*3; d += .01){ sunAng = b + d; const md = V.norm(V.sub(moonPos(m), cam.P)), me = V.dot(md, u), se = V.dot(sunDir(), u);
               if (me > .2 && me < .55 && (night ? se < -.2 && V.dot(md, sunDir()) < -.2 : se > .3)){ this.lookAt(md); return true; } }
             sunAng = b; return false; },
           moonDir(i){ const m = moons[i]; return m ? V.norm(V.sub(moonPos(m), cam.P)) : null; }, get moons(){ return moons; }, sunDir: () => sunDir(), get sun2(){ const u = planetPoints(); return { d: Array.from(u.uS2D), c: Array.from(u.uS2C), r: u.uS2R }; } };
})();
