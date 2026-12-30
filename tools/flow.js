// Injected by tools/flow.ps1: drives the user journey with real input events and real frames, and reports each step
// into document.title (read back over DevTools) and an on-page box. Two parts, each well inside the 60 s budget:
//   #part=a  galaxy -> warp -> system -> land -> fly -> descend -> dive -> cruise -> back to the galaxy -> pick a star
//   #part=b  galaxy jumps, black-hole zoom, deep link round trip, favourites, log, quality tiers, pinch, tour, context loss
(async () => {
  const A = window.__app, log = [];
  const part = (/[#&]part=([ab])/.exec(location.hash) || [, 'a'])[1];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;left:8px;top:8px;z-index:999;background:#000d;color:#7f7;font:13px monospace;padding:8px;margin:0;white-space:pre-wrap;max-width:95vw';
  document.body.appendChild(box);
  const note = s => { log.push(s); document.title = log.join(' > '); box.textContent = log.join('\n'); };
  const until = async (cond, ms = 8000) => { const t = performance.now(); while (!cond() && performance.now() - t < ms) await sleep(100); return cond(); };
  const key = (k, type = 'keydown') => dispatchEvent(new KeyboardEvent(type, { key: k }));
  const hold = async (k, ms) => { key(k); await sleep(ms); key(k, 'keyup'); };
  const fps = async ms => { let n = 0, run = true; const f = () => { if (!run) return; n++; requestAnimationFrame(f); }; requestAnimationFrame(f); await sleep(ms); run = false; return n / (ms/1000); };
  const err = () => document.getElementById('err').textContent.trim();
  const toastText = () => document.getElementById('toast').textContent;
  const canvas = document.getElementById('gl');
  const ptr = (type, id, x, y) => canvas.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, bubbles: true, pointerType: 'touch', isPrimary: id === 1 }));
  try {
    if (part === 'a'){
      note('shaders ready:' + await until(() => A.SystemView.ready() && A.PlanetView.ready(), 30000));
      document.getElementById('start').click(); await sleep(300);
      note(`galaxy: mode=${A.app.mode} fps=${(await fps(1000)).toFixed(0)}`);
      const d = A.randomDestination(); note(`dest star ${d.i}, planet ${d.k}`);
      A.GalaxyView.focusStar(d.i); await sleep(300);
      A.warpTo(d.i, d.k); note('warping:' + !!A.app.trans);
      note('arrived:' + await until(() => A.app.mode === 'system' && !A.app.trans, 6000) + ' selected=' + A.SystemView.selected);
      const p = A.app.star.planets[d.k]; note(`planet ${p.name} (${p.type}, life ${p.life})${A.app.star.companion ? ' binary' : ''}`);
      key('Enter');
      note('landed:' + await until(() => A.app.mode === 'planet' && !A.app.busy, 6000));
      note('planet shader:' + await until(() => A.PlanetView.ready() && A.PlanetView.stats().baked, 20000));
      const alt0 = A.PlanetView.stats().altKm;
      note(`orbit: fps=${(await fps(1500)).toFixed(0)} render=${Math.round(A.PlanetView.scale*100)}%`);
      await hold('w', 800);
      for (let i = 0; i < 25; i++) A.PlanetView.wheel(.75);
      await sleep(400);
      note(`descend: ${Math.round(alt0)} km -> ${A.PlanetView.stats().altKm.toFixed(1)} km`);
      note('dive:' + A.PlanetView.diveTo(innerWidth/2, innerHeight*.62));
      await until(() => !A.PlanetView.stats().flying, 6000);
      const s2 = A.PlanetView.stats(); note(`after dive: ${s2.altKm.toFixed(1)} km`);
      key('f'); await sleep(800); note(`cruise:${A.PlanetView.cruise} low fps=${(await fps(1500)).toFixed(0)} render=${Math.round(A.PlanetView.scale*100)}%`);
      note('ground clearance:' + (A.PlanetView.altitude() >= 0.00034));
      note('ambience:' + JSON.stringify(A.PlanetView.ambience()));
      key('Escape'); note('back to system:' + await until(() => A.app.mode === 'system' && !A.app.busy, 5000));
      key('Escape'); await sleep(200); key('Escape');
      note('back to galaxy:' + await until(() => A.app.mode === 'galaxy' && !A.app.busy, 5000));
      let sp = null; for (let i = 0; i < 5000 && !sp; i++){ const s = A.GalaxyView.screenOf([A.galaxy.pos[i*3], A.galaxy.pos[i*3+1], A.galaxy.pos[i*3+2]]); if (s && s[0] > 50 && s[1] > 50 && s[0] < innerWidth - 50 && s[1] < innerHeight - 50) sp = s; }
      note('galaxy pick:' + (sp ? A.GalaxyView.pick(sp[0], sp[1], 30) >= 0 : 'no star on screen'));
      note('log entries:' + JSON.parse(localStorage.getItem('byeolbada.log.v1') || '[]').length);
    } else {
      document.getElementById('start').click(); await sleep(300);
      const j = 3; A.app.selGal = -1; A.jumpGalaxy(j);
      const ok = await until(() => !A.app.trans && A.app.mode === 'galaxy', 15000);
      await sleep(500);
      note(`jump to galaxy ${j}:${ok && A.app.trans === null} stars=${A.galaxy.size.length} (${A.galaxy.size.length === GALAXIES[j].count}) fps=${(await fps(600)).toFixed(0)}`);
      // the planet visited at the end: start compiling its ray-march program now, so it overlaps the galaxy steps
      const d = A.randomDestination(), s = A.getStar(d.i, A.galaxy); A.PlanetView.prepare([s.planets[d.k]]);
      // zoom into the core: the lensing pass switches on and the first approach explains it
      A.GalaxyView.resetView(); for (let i = 0; i < 40; i++) A.GalaxyView.zoom(.8);
      note('black hole lens:' + await until(() => A.GalaxyView.lensOn && A.GalaxyView.coreDist < 6, 9000) + ` fps=${(await fps(800)).toFixed(0)}` + ' toast:' + /블랙홀/.test(toastText()));
      // pinch (two touch pointers moving apart) zooms in
      const d0 = A.GalaxyView.cam.tDist, cx = innerWidth/2, cy = innerHeight/2;
      A.GalaxyView.zoom(30); const d1 = A.GalaxyView.cam.tDist;
      ptr('pointerdown', 1, cx - 40, cy); ptr('pointerdown', 2, cx + 40, cy);
      for (let i = 1; i <= 6; i++){ ptr('pointermove', 1, cx - 40 - i*20, cy); ptr('pointermove', 2, cx + 40 + i*20, cy); await sleep(16); }
      ptr('pointerup', 1, cx - 160, cy); ptr('pointerup', 2, cx + 160, cy);
      note(`pinch zoom: ${d1.toFixed(1)} -> ${A.GalaxyView.cam.tDist.toFixed(1)} (${A.GalaxyView.cam.tDist < d1 * .6})`);
      A.GalaxyView.cam.tDist = d0;
      // favourites and the log
      A.addFav(); note('favourite:' + A.favs.length + ' ' + JSON.stringify(A.favs[0] && A.favs[0].name));
      document.getElementById('bLog').click(); await sleep(100);
      const rows = document.querySelectorAll('#logList .row.fav').length;
      document.querySelector('#logList .row.fav [data-act="ren"]').click(); await sleep(50);
      const inp = document.querySelector('#logList .row.fav input'); inp.value = '테스트 장소'; inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      note(`log: fav rows=${rows} renamed=${A.favs[0].name === '테스트 장소'}`);
      document.querySelector('#logList .row.fav [data-act="del"]').click();
      note('fav deleted:' + (A.favs.length === 0 && JSON.parse(localStorage.getItem('byeolbada.fav.v1')).length === 0));
      document.getElementById('logClose').click();
      // quality tiers cycle and persist
      const q0 = A.quality; document.getElementById('bQual').click(); const q1 = A.quality; document.getElementById('bQual').click(); document.getElementById('bQual').click();
      note(`quality: ${q0} -> ${q1} -> ${A.quality} stored=${localStorage.getItem('byeolbada.quality')} canvas=${canvas.width}x${canvas.height}`);
      // a planet deep link, its round trip through currentLink, and the tour from there
      A.app.mode = 'planet'; A.app.star = s; A.app.k = d.k; A.SystemView.enter(s, { planet: d.k });
      A.PlanetView.enter(s, s.planets[d.k], { alt: .004, at: [12, 34], pitch: -.2, head: 1.1, sunAng: 2 });
      const link = A.currentLink(), v = A.PlanetView.view();
      note(`link: ${link.length < 200 && /p=\d+,\d+,[\d.]+&at=12\.000,34\.000&pitch=-0\.200&hd=1\.100&sun=2\.000/.test(link)} head=${v.head.toFixed(3)}`);
      note('planet ready:' + await until(() => A.PlanetView.ready() && A.PlanetView.stats().baked, 25000));
      A.startTour(); await sleep(600);
      note(`tour: on=${A.tour.on} phase=${A.tour.phase} scene=${A.tour.i} toast=${JSON.stringify(toastText())} touring=${document.body.classList.contains('touring')}`);
      key('x'); await sleep(100); note('tour stops on a key:' + !A.tour.on);
      // GPU context loss: the app keeps the view and would reopen it (the reload is switched off for the test)
      window.__bbNoReload = true;
      const ext = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
      if (ext){ ext.loseContext(); note('context lost handled:' + await until(() => A.app.lost, 3000) + ' toast:' + /GPU/.test(toastText())); }
      else note('context loss: extension not available');
    }
  } catch (e) { note('EXC ' + e.message + ' ' + (e.stack || '').split('\n')[1]); }
  note('page errors:' + (err() ? err().slice(0, 300) : 'none'));
  note('DONE');
})();
