"use strict";
// ───────────── generative sound ─────────────
const Sound = (() => {
  let ac = null, master, verb, padBus, voices = [], wind = null, on = true, started = false, signalT = 0;
  const MODES = [[0,7,12,16,19],[0,7,10,15,19],[0,5,12,14,19],[0,3,7,14,17],[0,7,11,14,18]];
  const disabled = /nosound/.test(location.hash);   // test harness: headless Chrome has no audio device
  function start(){
    if (disabled) return;
    if (started){ if (ac.state === 'suspended') ac.resume(); return; }
    try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch { on = false; return; }
    started = true;
    master = ac.createGain(); master.gain.value = on ? .9 : 0; master.connect(ac.destination);
    verb = ac.createConvolver(); verb.buffer = impulse(1.8); const vg = ac.createGain(); vg.gain.value = .55; verb.connect(vg).connect(master);
    padBus = ac.createGain(); padBus.gain.value = 0; padBus.connect(verb); const dry = ac.createGain(); dry.gain.value = .35; padBus.connect(dry).connect(master);
    padBus.gain.linearRampToValueAtTime(.11, ac.currentTime + 4);
    for (let i = 0; i < 5; i++){
      const o1 = ac.createOscillator(), o2 = ac.createOscillator(), f = ac.createBiquadFilter(), g = ac.createGain(), lfo = ac.createOscillator(), lg = ac.createGain();
      o1.type = 'sawtooth'; o2.type = 'triangle'; o2.detune.value = 7 + i*3; o1.detune.value = -5 - i*2;
      f.type = 'lowpass'; f.frequency.value = 420 + i*60; f.Q.value = .7;
      lfo.frequency.value = .03 + i*.017; lg.gain.value = 180; lfo.connect(lg).connect(f.frequency);
      g.gain.value = i === 0 ? .5 : .28;
      o1.connect(f); o2.connect(f); f.connect(g).connect(padBus); o1.start(); o2.start(); lfo.start();
      voices.push({ o1, o2, g });
    }
    // wind: looping noise through a band-pass
    const nb = ac.createBuffer(1, ac.sampleRate*3, ac.sampleRate), d = nb.getChannelData(0); let last = 0;
    for (let i = 0; i < d.length; i++){ last = (last + (Math.random()*2 - 1)*.02) * .995; d[i] = last*6; }
    const src = ac.createBufferSource(); src.buffer = nb; src.loop = true;
    const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 500; bp.Q.value = .6;
    const wg = ac.createGain(); wg.gain.value = 0; src.connect(bp).connect(wg).connect(master); src.start();
    wind = { bp, g: wg };
    setMood(1, 0);
  }
  function impulse(sec){ const n = ac.sampleRate*sec, b = ac.createBuffer(2, n, ac.sampleRate);
    for (let c = 0; c < 2; c++){ const d = b.getChannelData(c); for (let i = 0; i < n; i++) d[i] = (Math.random()*2 - 1) * Math.pow(1 - i/n, 3.2); } return b; }
  // seed picks a chord; brightness 0..1 colours it
  function setMood(seed, brightness = .5){
    if (!started) return;
    const r = mulberry32(seed), root = [43.65, 49, 55, 58.27, 65.41, 73.42][Math.floor(r()*6)], mode = MODES[Math.floor(r()*MODES.length)];
    const t = ac.currentTime;
    voices.forEach((v, i) => { const f = root * Math.pow(2, mode[i]/12) * (i > 2 ? 2 : 1);
      for (const o of [v.o1, v.o2]){ o.frequency.cancelScheduledValues(t); o.frequency.setValueAtTime(o.frequency.value, t); o.frequency.exponentialRampToValueAtTime(f, t + 4); } });
  }
  function setWind(level, pitch = 500){ if (!wind) return; const t = ac.currentTime; wind.g.gain.setTargetAtTime(level * .5, t, .4); wind.bp.frequency.setTargetAtTime(pitch, t, .5); }
  function warp(){
    if (!started || !on) return;
    const t = ac.currentTime, n = ac.createBufferSource(), b = ac.createBuffer(1, ac.sampleRate*3, ac.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random()*2 - 1;
    n.buffer = b; const f = ac.createBiquadFilter(), g = ac.createGain(); f.type = 'bandpass'; f.Q.value = 2.5;
    f.frequency.setValueAtTime(180, t); f.frequency.exponentialRampToValueAtTime(5000, t + 2.3);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.35, t + 2.1); g.gain.exponentialRampToValueAtTime(.001, t + 2.9);
    n.connect(f).connect(g).connect(master); n.start(t);
    const o = ac.createOscillator(), og = ac.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(70, t + 2.25); o.frequency.exponentialRampToValueAtTime(28, t + 4.5);
    og.gain.setValueAtTime(0, t + 2.2); og.gain.linearRampToValueAtTime(.5, t + 2.3); og.gain.exponentialRampToValueAtTime(.001, t + 5);
    o.connect(og).connect(verb); o.connect(og); og.connect(master); o.start(t + 2.2); o.stop(t + 5.2);
  }
  function blip(f = 880, d = .12, v = .06){ if (!started || !on) return; const t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(f, t); g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(.0001, t + d);
    o.connect(g); g.connect(master); g.connect(verb); o.start(t); o.stop(t + d + .05); }
  function whoosh(){ if (!started || !on) return; const t = ac.currentTime, n = ac.createBufferSource(), b = ac.createBuffer(1, ac.sampleRate*1.5, ac.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random()*2 - 1) * Math.sin(i/d.length*Math.PI);
    n.buffer = b; const f = ac.createBiquadFilter(), g = ac.createGain(); f.type = 'lowpass'; f.frequency.setValueAtTime(300, t); f.frequency.linearRampToValueAtTime(1600, t + 1.2);
    g.gain.value = .25; n.connect(f).connect(g).connect(master); n.start(t); }
  // faint structured beeps from inhabited worlds
  function tick(dt, civ){
    if (!started || !on || !civ) return;
    signalT -= dt; if (signalT > 0) return; signalT = 7 + Math.random()*6;
    const pattern = [1,0,1,1,0,1,0,0,1,1,1], t0 = ac.currentTime;
    pattern.forEach((b, i) => { if (!b) return; const t = t0 + i*.11, o = ac.createOscillator(), g = ac.createGain(), f = ac.createBiquadFilter();
      o.type = 'square'; o.frequency.value = 1320; f.type = 'bandpass'; f.frequency.value = 1300; f.Q.value = 8;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.018, t + .01); g.gain.linearRampToValueAtTime(0, t + .08);
      o.connect(f).connect(g); g.connect(verb); g.connect(master); o.start(t); o.stop(t + .1); });
  }
  // ambience of a living world: surf (brown noise swelling like breaking waves), birdsong, crickets. a = levels 0..1
  let amb = null, chirpT = 0, crickT = 0;
  function ambience(dt, a){
    if (!started) return;
    a = a || { birds: 0, crickets: 0, surf: 0 };
    if (!amb){
      const nb = ac.createBuffer(1, ac.sampleRate*4, ac.sampleRate), d = nb.getChannelData(0); let last = 0;
      for (let i = 0; i < d.length; i++){ last = (last + (Math.random()*2 - 1)*.04) * .998; d[i] = last*3.5; }
      const src = ac.createBufferSource(); src.buffer = nb; src.loop = true;
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600; const g = ac.createGain(); g.gain.value = 0;
      src.connect(lp).connect(g).connect(master); g.connect(verb); src.start(); amb = { lp, g, t: 0 };
      // rain: white noise, band-passed into a hiss with a soft patter on top
      const wb = ac.createBuffer(1, ac.sampleRate*3, ac.sampleRate), wd = wb.getChannelData(0); for (let i = 0; i < wd.length; i++) wd[i] = Math.random()*2 - 1;
      const rs = ac.createBufferSource(); rs.buffer = wb; rs.loop = true;
      const hp = ac.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = 2600; hp.Q.value = .5; const rg = ac.createGain(); rg.gain.value = 0;
      rs.connect(hp).connect(rg).connect(master); rs.start(); amb.rain = rg;
    }
    amb.t += dt;
    const sw = Math.max(0, Math.sin(amb.t*.62) * Math.sin(amb.t*.21 + 1.3)), now = ac.currentTime;   // irregular sets of waves
    amb.g.gain.setTargetAtTime(on ? a.surf * (.08 + .3*sw) : 0, now, .35);
    amb.lp.frequency.setTargetAtTime(350 + 1400*sw, now, .35);
    amb.rain.gain.setTargetAtTime(on ? (a.rain || 0) * (.16 + .04*Math.sin(amb.t*.7)) : 0, now, .6);
    if (!on) return;
    chirpT -= dt; if (a.birds > .05 && chirpT <= 0){ chirpT = (.3 + Math.random()*2.4) / (.4 + a.birds); chirp(a.birds); }
    crickT -= dt; if (a.crickets > .05 && crickT <= 0){ crickT = .18 + Math.random()*.45; cricket(a.crickets); }
  }
  function voice(o, g, v){ const p = ac.createStereoPanner ? ac.createStereoPanner() : null;
    o.connect(g); if (p){ p.pan.value = v; g.connect(p).connect(master); } else g.connect(master); g.connect(verb); }
  function chirp(v){
    const t = ac.currentTime + .02, n = 1 + Math.floor(Math.random()*5), f0 = 2100 + Math.random()*2600, up = Math.random() < .5, pan = Math.random()*1.6 - .8;
    for (let i = 0; i < n; i++){
      const o = ac.createOscillator(), g = ac.createGain(), tt = t + i*(.06 + Math.random()*.06), f = f0*(1 + (Math.random() - .5)*.12);
      o.type = 'sine'; o.frequency.setValueAtTime(f, tt); o.frequency.exponentialRampToValueAtTime(f*(up ? 1.45 : .68), tt + .055);
      g.gain.setValueAtTime(0, tt); g.gain.linearRampToValueAtTime(.022*v, tt + .008); g.gain.exponentialRampToValueAtTime(.0001, tt + .075);
      voice(o, g, pan); o.start(tt); o.stop(tt + .09);
    }
  }
  function cricket(v){
    const t = ac.currentTime + .02, f = 4300 + Math.random()*600, pan = Math.random()*1.4 - .7;
    for (let i = 0; i < 3; i++){
      const o = ac.createOscillator(), g = ac.createGain(), tt = t + i*.028;
      o.type = 'sine'; o.frequency.value = f; g.gain.setValueAtTime(0, tt); g.gain.linearRampToValueAtTime(.008*v, tt + .004); g.gain.linearRampToValueAtTime(0, tt + .02);
      voice(o, g, pan); o.start(tt); o.stop(tt + .03);
    }
  }
  // deep space: near the galaxy's black hole a slow sub-bass throb with a dark, swelling roar (the accretion disc);
  // inside a nebula a high glassy shimmer of sine partials drifting in and out. hole, neb: levels 0..1
  let deep = null;
  function space(dt, hole, neb, seed = 0){
    if (!started) return;
    if (!deep){
      const g = ac.createGain(); g.gain.value = 0; g.connect(master); g.connect(verb);
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 140; lp.connect(g);
      for (const f of [30.87, 32.7, 46.25]){ const o = ac.createOscillator(); o.type = f > 40 ? 'triangle' : 'sine'; o.frequency.value = f;
        const og = ac.createGain(); og.gain.value = f > 40 ? .25 : .6; o.connect(og).connect(lp); o.start(); }
      const nb = ac.createBuffer(1, ac.sampleRate*4, ac.sampleRate), d = nb.getChannelData(0); let last = 0;
      for (let i = 0; i < d.length; i++){ last = (last + (Math.random()*2 - 1)*.03) * .997; d[i] = last*4; }
      const src = ac.createBufferSource(); src.buffer = nb; src.loop = true; const rl = ac.createBiquadFilter(); rl.type = 'lowpass'; rl.frequency.value = 220;
      const rg = ac.createGain(); rg.gain.value = 0; src.connect(rl).connect(rg).connect(master); rg.connect(verb); src.start();
      const ng = ac.createGain(); ng.gain.value = 0; ng.connect(verb); const nd = ac.createGain(); nd.gain.value = .3; ng.connect(nd).connect(master);
      const parts = [0, 7, 12, 19, 24].map((st, i) => { const o = ac.createOscillator(), og = ac.createGain(); o.type = 'sine'; o.frequency.value = 880; og.gain.value = 0;
        o.connect(og).connect(ng); o.start(); return { o, g: og, st, ph: i*1.7 }; });
      deep = { g, rg, rl, ng, parts, t: 0, seed: -1 };
    }
    const now = ac.currentTime; deep.t += dt;
    const throb = .55 + .45*Math.sin(deep.t*TAU/3.4);
    deep.g.gain.setTargetAtTime(on ? hole*.32*throb : 0, now, .25);
    deep.rg.gain.setTargetAtTime(on ? hole*hole*.22*(.6 + .4*Math.sin(deep.t*.37)) : 0, now, .5);
    deep.rl.frequency.setTargetAtTime(160 + 380*hole*throb, now, .3);
    if (seed !== deep.seed && neb > 0){ deep.seed = seed; const r = mulberry32(seed >>> 0), root = [523.25, 587.33, 659.25, 698.46, 783.99][Math.floor(r()*5)];
      deep.parts.forEach(p => p.o.frequency.setTargetAtTime(root * Math.pow(2, p.st/12), now, .8)); }
    deep.ng.gain.setTargetAtTime(on ? neb*.06 : 0, now, .8);
    deep.parts.forEach((p, i) => p.g.gain.setTargetAtTime(.3 + .7*Math.max(0, Math.sin(deep.t*(.11 + i*.037) + p.ph)), now, .5));
  }
  function jump(){
    if (!started || !on) return;
    const now = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(140, now); o.frequency.exponentialRampToValueAtTime(340, now + .14);
    g.gain.setValueAtTime(.14, now); g.gain.exponentialRampToValueAtTime(.0001, now + .16);
    o.connect(g).connect(master); o.start(now); o.stop(now + .18);
  }
  function land(k = .5){
    if (!started || !on) return;
    const now = ac.currentTime, o = ac.createOscillator(), g = ac.createGain(), v = clamp(k, .15, 1);
    o.type = 'triangle'; o.frequency.setValueAtTime(95 + 30*v, now); o.frequency.exponentialRampToValueAtTime(36, now + .16);
    g.gain.setValueAtTime(.22*v, now); g.gain.exponentialRampToValueAtTime(.0001, now + .19);
    o.connect(g).connect(master); o.start(now); o.stop(now + .21);
  }
  function splash(){
    if (!started || !on) return;
    const now = ac.currentTime, len = Math.floor(ac.sampleRate * .42), buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random()*2 - 1) * Math.pow(1 - i/len, 1.8);
    const src = ac.createBufferSource(); src.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(900, now); f.frequency.exponentialRampToValueAtTime(280, now + .38); f.Q.value = .9;
    const g = ac.createGain(); g.gain.setValueAtTime(.22, now); g.gain.exponentialRampToValueAtTime(.0001, now + .4);
    src.connect(f).connect(g).connect(master); src.start(now);
  }
  function toggle(){ on = !on; if (started) master.gain.setTargetAtTime(on ? .9 : 0, ac.currentTime, .2); return on; }
  return { start, setMood, setWind, warp, blip, whoosh, tick, ambience, space, jump, land, splash, toggle, get on(){ return on; } };
})();
