"use strict";
// ───────────── app: scenes, transitions, UI, input ─────────────
const $ = id => document.getElementById(id);
const ov = $('ov'), octx = ov.getContext('2d');
if (!gl) { $('err').style.display = 'block'; $('err').textContent = 'WebGL2를 지원하지 않는 브라우저입니다. 최신 Chrome / Edge / Firefox에서 열어 주세요.'; throw new Error('no webgl2'); }

let galaxy = buildGalaxy();
GalaxyView.init(galaxy); SystemView.init(); PlanetView.init();
const P_warp = program(VS_FULL, FS_WARP, 'warp'), P_dim = program(VS_FULL, FS_DIM, 'dim');
let introA = 1;   // opacity of the title-screen dimming (fades with the title card)

const app = { mode:'galaxy', trans:null, busy:false, star:null, k:-1, warpTint:[.6,.75,1], selGal:-1 };
const LOG_KEY = 'byeolbada.log.v1';
let log = (() => { try { return JSON.parse(localStorage.getItem(LOG_KEY)) || []; } catch { return []; } })();
const vkey = (i, g = GALAXY_INDEX) => g + ':' + i;            // visited stars, per galaxy (old log entries are in galaxy 0)
const visited = new Set(log.map(e => vkey(e.s, e.g || 0)));
const visitedHere = () => { const pre = GALAXY_INDEX + ':', out = []; for (const v of visited) if (v.startsWith(pre)) out.push(+v.slice(pre.length)); return out; };
function record(star, p){
  if (log.some(e => (e.g || 0) === GALAXY_INDEX && e.s === star.i && e.k === p.k)) return;
  log.unshift({ g: GALAXY_INDEX, s: star.i, k: p.k, name: p.name, type: p.type, life: p.life, t: Date.now() }); visited.add(vkey(star.i));
  try { localStorage.setItem(LOG_KEY, JSON.stringify(log.slice(0, 300))); } catch {}
  if (p.life === 3) toast(`🛰️ ${p.name}: 문명 발견! 탐사 일지에 기록했습니다.`);
}

// ───── quality tiers: device-pixel cap, ray-marched pixel cap, GPU-time budget of the planet view ─────
const QUALITY = [{ label:'낮음', dpr:1, pix:1.1e6, gpu:7 }, { label:'보통', dpr:2, pix:2.4e6, gpu:11 }, { label:'높음', dpr:2, pix:4.2e6, gpu:16 }];
const Q_KEY = 'byeolbada.quality';
let qi = (() => { const v = localStorage.getItem(Q_KEY); return v !== null ? clamp(+v | 0, 0, 2) : matchMedia('(pointer: coarse)').matches ? 0 : 1; })();
function applyQuality(say){
  const Q = QUALITY[qi]; PlanetView.maxPix = Q.pix; PlanetView.gpuBudget = Q.gpu; resize();
  $('bQual').innerHTML = `⚙ ${Q.label}<kbd>G</kbd>`;
  if (say) toast(`화질: ${Q.label}${qi === 0 ? ' · 해상도를 낮춰 부드럽게' : qi === 2 ? ' · 더 선명하게 (GPU 부담 큼)' : ''}`);
}
// ───── sizing ─────
let dpr = 1;
function resize(){
  dpr = Math.min(window.devicePixelRatio || 1, QUALITY[qi].dpr);
  canvas.width = Math.round(innerWidth*dpr); canvas.height = Math.round(innerHeight*dpr);
  ov.width = canvas.width; ov.height = canvas.height;
}
addEventListener('resize', resize); applyQuality();

// ───── UI helpers ─────
let toastT; function toast(m, ms = 3200){ const t = $('toast'); t.textContent = m; t.style.opacity = 1; clearTimeout(toastT); toastT = setTimeout(() => t.style.opacity = 0, ms); }
const lifeTag = p => p.life === 3 ? '<span class="tag civ">문명</span>' : p.life >= 1 ? `<span class="tag life">${LIFE[p.life]}</span>` : '';
const yearText = d => d > 800 ? `${fmt(d/365.25, 1)}년` : `${fmt(d)}일`;
function planetTable(p){
  return `<table>
    <tr><td>유형</td><td>${PLANET_TYPES[p.type].icon} ${PLANET_TYPES[p.type].label}</td></tr>
    <tr><td>반지름</td><td>${fmt(p.radiusKm)} km</td></tr>
    <tr><td>표면 중력</td><td>${fmt(p.gravity, 2)} g</td></tr>
    <tr><td>평균 기온</td><td>${fmt(p.tempC)} °C</td></tr>
    <tr><td>대기</td><td>${p.atmo}</td></tr>
    <tr><td>하루 / 1년</td><td>${fmt(p.day, 1)}시간 / ${yearText(p.period)}</td></tr>
    <tr><td>궤도 반지름</td><td>${fmt(p.a, 2)} AU</td></tr>
    <tr><td>위성 · 고리</td><td>${p.moons}개${p.rings ? ' · 고리 있음' : ''}</td></tr>
    <tr><td>생명</td><td>${LIFE[p.life]}</td></tr></table>`;
}
const companionRow = s => s.companion ? `<tr><td>동반성</td><td>${s.companion.cls}형 ${s.companion.label} · ${fmt(s.companion.temp)} K · 공전 ${fmt(s.companion.periodD, 1)}일</td></tr>` : '';
function crumb(){
  const parts = [`<span class="logo">별바다</span>`, `<b data-go="galaxy">${GALAXY_NAME} 은하</b>`];
  if (app.mode !== 'galaxy' && app.star) parts.push('›', `<b data-go="system">${app.star.name}</b>`);
  if (app.mode === 'planet') parts.push('›', `<b>${app.star.planets[app.k].name}</b>`);
  $('crumb').innerHTML = parts.join(' ');
  $('crumb').querySelectorAll('[data-go]').forEach(el => el.onclick = () => { if (el.dataset.go === 'galaxy') toGalaxy(); else if (app.mode === 'planet') backToSystem(); });
}
function panel(){
  const P = $('panel');
  if (app.trans){ P.innerHTML = ''; return; }
  if (app.mode === 'galaxy'){
    const sel = GalaxyView.selected;
    if (app.selGal >= 0){
      const n = neighbours(GALAXY_INDEX).find(n => n.j === app.selGal), g = n.g;
      P.innerHTML = `<h2>${g.name} 은하</h2><div class="sub">${g.label} · 지름 ${g.size}</div>
        <div class="desc">${g.note}</div>
        <table><tr><td>거리</td><td>약 ${fmt(n.dist, 1)}백만 광년</td></tr><tr><td>별</td><td>${fmt(g.count)}개</td></tr><tr><td>기록한 행성</td><td>${log.filter(e => (e.g || 0) === n.j).length}개</td></tr></table>
        <div class="btns"><button class="primary" id="pJump">은하 도약<kbd>Enter</kbd></button><button id="pClose">닫기<kbd>Esc</kbd></button></div>`;
      $('pJump').onclick = () => jumpGalaxy(n.j); $('pClose').onclick = () => { app.selGal = -1; panel(); };
      return;
    }
    if (sel < 0){
      const here = visitedHere().length;
      P.innerHTML = `<h2>${GALAXY_NAME} 은하</h2><div class="sub">${GAL.label} · 지름 ${GAL.size}</div>
        <div class="desc">${GAL.note}</div>
        <table><tr><td>별</td><td>${fmt(STAR_COUNT)}개</td></tr><tr><td>탐사한 별</td><td>${here}개</td></tr><tr><td>기록한 행성</td><td>${log.filter(e => (e.g || 0) === GALAXY_INDEX).length}개</td></tr></table>
        <div class="desc">별을 클릭하면 그 별의 정보가 나오고, 더블클릭하면 바로 워프합니다. 어디로 갈지 모르겠다면 <b>무작위 목적지</b>를 눌러 보세요. 생명이 있는 행성으로 데려다 줍니다.</div>
        ${galaxy.lm.length ? `<div class="sub" style="margin-top:14px">이름난 성운 · 누르면 그 안으로 날아갑니다</div>
        <div class="plist">${galaxy.lm.map((n, i) => `<div class="prow" data-n="${i}"><span>${['🌸', '💠', '🪐'][n.kind]}</span><span>${n.name} <small>${n.label}</small></span><span></span></div>`).join('')}</div>` : ''}
        <div class="sub" style="margin-top:14px">이웃 은하 · 하늘에 보이는 은하를 눌러도 됩니다</div>
        <div class="plist">${neighbours(GALAXY_INDEX).sort((a, b) => a.dist - b.dist).map(n => `<div class="prow" data-g="${n.j}"><span>🌌</span><span>${n.g.name} <small>${n.g.label}</small></span><span><small>${fmt(n.dist, 1)}백만 광년</small></span></div>`).join('')}</div>`;
      P.querySelectorAll('.prow[data-g]').forEach(el => el.onclick = () => { app.selGal = +el.dataset.g; Sound.blip(520); panel(); });
      P.querySelectorAll('.prow[data-n]').forEach(el => el.onclick = () => flyNebula(+el.dataset.n));
      return;
    }
    const s = getStar(sel, galaxy);
    P.innerHTML = `<h2>${s.name}</h2><div class="sub">${s.cat} · ${s.cls}형 ${s.label}${s.companion ? ' · <b>쌍성</b>' : ''}</div>
      <table><tr><td>표면 온도</td><td>${fmt(s.temp)} K</td></tr><tr><td>광도</td><td>태양의 ${fmt(s.L, s.L < 1 ? 3 : 1)}배</td></tr>
      <tr><td>반지름</td><td>태양의 ${fmt(s.R, 2)}배</td></tr>${companionRow(s)}<tr><td>행성</td><td>${s.planets.length}개</td></tr></table>
      <div class="plist">${s.planets.map(p => `<div class="prow"><span>${PLANET_TYPES[p.type].icon}</span><span>${p.name} <small>${PLANET_TYPES[p.type].label}</small></span><span>${lifeTag(p)}</span></div>`).join('')}</div>
      <div class="btns"><button class="primary" id="pWarp">워프<kbd>Enter</kbd></button><button id="pClose">닫기<kbd>Esc</kbd></button></div>`;
    $('pWarp').onclick = () => warpTo(sel); $('pClose').onclick = () => { GalaxyView.resetView(); panel(); };
  } else if (app.mode === 'system'){
    const s = app.star, k = SystemView.selected;
    const list = `<div class="plist">${s.planets.map((p, i) => `<div class="prow ${i === k ? 'on' : ''}" data-k="${i}"><span>${PLANET_TYPES[p.type].icon}</span><span>${p.name} <small>${PLANET_TYPES[p.type].label}</small></span><span>${lifeTag(p)}</span></div>`).join('')}</div>`;
    if (k < 0){
      P.innerHTML = `<h2>${s.name}</h2><div class="sub">${s.cat} · ${s.cls}형 ${s.label} · ${fmt(s.temp)} K</div>
        ${s.companion ? `<div class="desc">두 별이 서로를 도는 쌍성계입니다. 동반성은 ${s.companion.cls}형 ${s.companion.label}(${fmt(s.companion.temp)} K)이고, 행성들은 두 별을 함께 돕니다. 행성 하늘에는 해가 둘 뜹니다.</div>` : ''}${list}
        <div class="desc">행성을 클릭해 살펴보고, 더블클릭하거나 Enter를 누르면 착륙합니다.</div>
        <div class="btns"><button id="pBack">은하로<kbd>Esc</kbd></button></div>`;
    } else {
      const p = s.planets[k];
      P.innerHTML = `<h2>${p.name}</h2><div class="sub">${PLANET_TYPES[p.type].label} ${lifeTag(p)}</div>
        <div class="desc">${p.desc}</div>${planetTable(p)}
        <div class="btns"><button class="primary" id="pLand">${p.type === 'gas' ? '구름 위로 진입' : '착륙'}<kbd>Enter</kbd></button><button id="pBack">항성계 보기<kbd>Esc</kbd></button></div>
        <div class="sub" style="margin-top:14px">다른 행성</div>${list}`;
      $('pLand').onclick = () => land(k);
    }
    $('pBack').onclick = () => k >= 0 ? (SystemView.select(-1), panel()) : toGalaxy();
    P.querySelectorAll('.prow[data-k]').forEach(el => el.onclick = () => { SystemView.select(+el.dataset.k); Sound.blip(660); panel(); });
  } else {
    const p = app.star.planets[app.k];
    const gBtn = p.type === 'gas' ? '' : `<button id="pGrav" class="${PlanetView.stats().grav.on ? 'primary' : ''}">${PlanetView.stats().grav.on ? '중력 체험 끄기' : '🪂 중력 체험'}<kbd>Space</kbd></button>`;
    const poiBtns = p.type === 'gas' ? '' : `<div class="btns" style="margin-top:6px">` +
      (p.life === 3 ? `<button data-poi="town">🏘 정착지</button>` : '') +
      (p.life >= 2 ? `<button data-poi="herd">🐾 생태계</button>` : p.life === 1 ? `<button data-poi="herd">🦠 군락</button>` : `<button data-poi="crater">🪨 분화구</button>`) +
      ((p.type === 'terra' || p.type === 'ocean') ? `<button data-poi="coast">🏖 해안</button>` : '') +
      `<button data-poi="peak">⛰ 산맥</button></div>`;
    P.innerHTML = `<h2>${p.name}</h2><div class="sub">${PLANET_TYPES[p.type].label} ${lifeTag(p)}</div>
      <div class="desc">${p.desc}</div>${planetTable(p)}
      <div class="slider"><span>시간 흐름</span><input id="pDay" type="range" min="0" max="0.6" step="0.005" value="${PlanetView.daySpeed}"></div>
      <div class="btns">${gBtn}<button id="pCruise">${PlanetView.cruise ? '자동 비행 끄기' : '자동 비행'}<kbd>F</kbd></button><button id="pOrbit">궤도로 복귀<kbd>Esc</kbd></button></div>${poiBtns}`;
    $('pDay').oninput = e => PlanetView.daySpeed = +e.target.value;
    if ($('pGrav')) $('pGrav').onclick = () => { const on = PlanetView.toggleGravity(); if (on) toast(`🪂 중력 체험 시작 · ${fmt(p.gravity, 2)} g (Space 점프 · Q/E 해제)`); panel(); };
    $('pCruise').onclick = () => { PlanetView.toggleCruise(); panel(); };
    $('pOrbit').onclick = backToSystem;
    P.querySelectorAll('button[data-poi]').forEach(el => el.onclick = () => {
      if (PlanetView.goToPoi(el.dataset.poi)){ Sound.whoosh(); toast(`${el.textContent.trim()} 지점으로 이동했습니다`); }
      else toast('적합한 지점을 찾지 못했습니다');
    });
  }
}

// ───── transitions ─────
function fadeTo(fn, color = '#000', ms = 650){
  app.busy = true; const f = $('fade'); f.style.background = color; f.style.transition = `opacity ${ms}ms`; f.style.opacity = 1;
  setTimeout(() => { fn(); f.style.transition = 'opacity 900ms'; f.style.opacity = 0; app.busy = false; crumb(); panel(); }, ms + 30);
}
function warpTo(i, k = -1){
  if (app.trans || app.busy) return;
  const s = getStar(i, galaxy);
  PlanetView.prepare([...(k >= 0 ? [s.planets[k]] : []), ...s.planets]);   // compile during the warp, not after it
  if (app.mode === 'galaxy') GalaxyView.focusStar(i, true);
  app.trans = { kind:'warp', t:0, dur:2.5, star:s, k };
  app.warpTint = s.color;
  Sound.warp(); panel();
}
// intergalactic jump: turn to face the other galaxy, streak, flash, and arrive far above the new disc
function jumpGalaxy(j){
  if (app.trans || app.busy || app.mode !== 'galaxy' || j === GALAXY_INDEX) return;
  const n = neighbours(GALAXY_INDEX).find(x => x.j === j);
  GalaxyView.face(n.dir); app.selGal = -1;
  app.trans = { kind:'gal', t:0, dur:3.6, j }; app.warpTint = GALAXIES[j].tint;
  Sound.warp(); panel();
}
function switchGalaxy(j){
  setGalaxy(j); galaxy = buildGalaxy(); GalaxyView.setGalaxyData(galaxy); GalaxyView.arrive();
  app.star = null; app.k = -1; app.selGal = -1;
}
function finishGalaxyJump(){
  const { j } = app.trans; app.trans = null;
  switchGalaxy(j);
  const f = $('fade'); f.style.transition = 'none'; f.style.background = '#fff'; f.style.opacity = 1;
  requestAnimationFrame(() => { f.style.transition = 'opacity 1800ms'; f.style.opacity = 0; });
  Sound.setMood(GALAXY_SEED); crumb(); panel();
  toast(`${GALAXY_NAME} 은하 도착 · ${GAL.label} · 별 ${fmt(STAR_COUNT)}개`, 4200);
}
function finishWarp(){
  if (app.trans.kind === 'gal') return finishGalaxyJump();
  const { star, k } = app.trans; app.trans = null;
  app.mode = 'system'; app.star = star; app.k = -1;
  SystemView.enter(star, { planet: k });
  // start compiling the ray-march programs this system's planets need, the one already chosen first
  PlanetView.prepare([...(k >= 0 ? [star.planets[k]] : []), ...star.planets]);
  visited.add(vkey(star.i));
  const f = $('fade'); f.style.transition = 'none'; f.style.background = '#fff'; f.style.opacity = 1;
  requestAnimationFrame(() => { f.style.transition = 'opacity 1400ms'; f.style.opacity = 0; });
  Sound.setMood(star.seed); crumb(); panel();
  toast(`${star.name} 항성계 도착 · 행성 ${star.planets.length}개`);
}
function land(k){
  if (app.busy) return;
  SystemView.select(k); Sound.whoosh();
  SystemView.cam.tDist = app.star.planets[k].visR * 2.4;
  setTimeout(() => fadeTo(() => {
    app.mode = 'planet'; app.k = k;
    PlanetView.enter(app.star, app.star.planets[k]);
    record(app.star, app.star.planets[k]);
    Sound.setMood(app.star.planets[k].seed);
  }, '#000', 500), 700);
}
function backToSystem(){
  if (app.busy) return;
  fadeTo(() => { app.mode = 'system'; SystemView.enter(app.star, { planet: app.k, time: SystemView.t }); Sound.setWind(0); Sound.setMood(app.star.seed); });
}
function toGalaxy(){
  if (app.busy || app.trans) return;
  fadeTo(() => { app.mode = 'galaxy'; Sound.setWind(0); if (app.star) GalaxyView.focusStar(app.star.i); GalaxyView.cam.tDist = 30; Sound.setMood(GALAXY_SEED); });
}
const NEB_NOTE = ['젊은 별들의 자외선에 수소가 붉게 빛나고, 뜨거운 별 가까이에서는 산소가 청록색으로 빛납니다. 어두운 줄기는 먼지입니다.',
  '스스로 빛나지 않는 먼지 구름이 가까운 별빛을 흩뜨려 푸르게 보입니다.',
  '수명을 다한 별이 벗어 던진 껍질입니다. 가운데의 작은 별은 식어 가는 백색 왜성입니다.'];
function flyNebula(i){
  if (app.trans || app.busy || app.mode !== 'galaxy') return;
  const n = galaxy.lm[i]; app.selGal = -1; GalaxyView.flyToNebula(i); Sound.whoosh();
  toast(`${n.name} · ${n.label} · ${NEB_NOTE[n.kind]}`, 6500); panel();
}
function randomDestination(){
  for (let tries = 0; tries < 600; tries++){
    const i = Math.floor(Math.random()*STAR_COUNT), s = getStar(i, galaxy);
    const c = s.planets.map((p, k) => ({ k, score: (p.life >= 2 ? 3 : 0) + (p.life === 3 ? 3 : 0) + (p.rings ? 2 : 0) + (p.type === 'lava' ? 1 : 0) }))
      .filter(x => x.score >= 3);
    if (c.length){ const pick = c[Math.floor(Math.random()*c.length)]; return { i, k: pick.k }; }
    starCache.delete(i);
  }
  return { i: 0, k: 0 };
}

// ───── shareable links: the current view as a deep link (the same format the router reads) ─────
function currentLink(){
  const q = ['auto']; if (GALAXY_INDEX) q.push('gal=' + GALAXY_INDEX);
  if (app.mode === 'planet' && app.star){ const v = PlanetView.view();
    q.push(`p=${app.star.i},${app.k},${v.alt.toFixed(5)}`, `at=${v.lat.toFixed(3)},${v.lon.toFixed(3)}`, `pitch=${v.pitch.toFixed(3)}`, `hd=${v.head.toFixed(3)}`, `sun=${v.sunAng.toFixed(3)}`); }
  else if (app.mode === 'system' && app.star){ q.push('s=' + app.star.i); if (SystemView.selected >= 0) q.push('k=' + SystemView.selected); }
  else if (GalaxyView.selected >= 0) q.push('g=' + GalaxyView.selected);
  return q.join('&');
}
const fullLink = () => location.href.split('#')[0] + '#' + currentLink();
function copyLink(){
  const url = fullLink(), done = () => toast('🔗 지금 장면의 링크를 복사했습니다. 열면 같은 자리, 같은 시각에서 시작합니다');
  const fallback = () => { const t = document.createElement('textarea'); t.value = url; document.body.appendChild(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {} t.remove(); ok ? done() : toast('링크: ' + url, 9000); };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(url).then(done, fallback); else fallback();
}
// favourites: named deep links, kept with the log
const FAV_KEY = 'byeolbada.fav.v1';
let favs = (() => { try { return JSON.parse(localStorage.getItem(FAV_KEY)) || []; } catch { return []; } })();
const saveFavs = () => { try { localStorage.setItem(FAV_KEY, JSON.stringify(favs.slice(0, 120))); } catch {} };
function favName(){
  if (app.mode === 'planet'){ const s = PlanetView.stats(), p = app.star.planets[app.k];
    const tod = s.sunElev > 8 ? '낮' : s.sunElev > -6 ? (s.sunElev > 0 ? '해질녘' : '박명') : '밤';
    return `${p.name} · ${tod} · 고도 ${s.altKm > 1000 ? fmt(s.altKm) : fmt(s.altKm, 1)} km`; }
  if (app.mode === 'system') return `${app.star.name} 항성계`;
  if (GalaxyView.selected >= 0) return `${getStar(GalaxyView.selected, galaxy).name} (${GALAXY_NAME} 은하)`;
  return `${GALAXY_NAME} 은하${GalaxyView.lensOn ? ' 중심 블랙홀' : ''}`;
}
function addFav(){
  if (app.trans || app.busy) return;
  const icon = app.mode === 'planet' ? PLANET_TYPES[app.star.planets[app.k].type].icon : app.mode === 'system' ? '☀️' : '🌌';
  const f = { name: favName(), link: currentLink(), icon, g: GALAXY_INDEX, t: Date.now() };
  favs.unshift(f); saveFavs(); Sound.blip(880);
  toast(`★ 즐겨찾기에 담았습니다: ${f.name} · 탐사 일지(L)에서 이름을 바꿀 수 있습니다`, 4200);
}
function openLink(link){ location.hash = link; location.reload(); }

// ───── tour: picks a living world, lands, and films a few scenes on it (coast, sunset, moonlit night), then moves on ─────
const tour = { on:false };
function startTour(){
  if (app.trans || app.busy) return;
  Object.assign(tour, { on:true, phase: app.mode === 'planet' ? 'scenes' : 'go', t: app.mode === 'planet' ? 1e9 : 0, i:0, seed: (Math.random()*1e6) | 0, day0: PlanetView.daySpeed });
  document.body.classList.add('touring'); $('bTour').classList.add('on');
  toast('🎬 자동 투어를 시작합니다 · 아무 키나 누르거나 화면을 만지면 멈춥니다', 5000);
}
function stopTour(quiet){
  if (!tour.on) return;
  tour.on = false; document.body.classList.remove('touring'); $('bTour').classList.remove('on');
  PlanetView.daySpeed = tour.day0; PlanetView.setCruise(false); panel();
  if (!quiet) toast('투어를 멈췄습니다. 여기서부터 직접 둘러보세요');
}
// look along a horizontal direction h, pitched up by p (radians)
function aim(h, p){ const u = PlanetView.upDir, f = V.norm(V.sub(h, V.scale(u, V.dot(h, u))));
  PlanetView.lookAt(V.norm(V.add(V.scale(f, Math.cos(p)), V.scale(u, Math.sin(p))))); }
const TOUR_SCENES = {
  low(P){ const s = P.findSpots(.0006, .008, .95, 1, tour.seed++)[0]; if (!s) return null;
    P.placeAt(s, .0011, -.1); P.sunTo(24); aim(V.rot(P.sunDir(), P.upDir, 1.9), -.1); P.setCruise(true); P.daySpeed = .008;
    return P.planet.vis.sea > 0 ? '해안 저공 비행' : '저공 비행'; },
  sunset(P){ const s = P.findSpots(.002, .03, .9, 1, tour.seed++)[0]; if (!s) return null;
    P.placeAt(s, .0018, 0); P.sunTo(3); aim(V.rot(P.sunDir(), P.upDir, .35), .02); P.setCruise(true); P.daySpeed = .004; return '해 질 녘'; },
  night(P){ if (!P.moons.length) return null; const s = P.findSpots(.001, .02, .9, 1, tour.seed++)[0]; if (!s) return null;
    P.placeAt(s, .0025, 0); if (!P.aimMoon(0, true)) return null; P.setCruise(false); P.daySpeed = 0; return '달밤'; },
  clouds(P){ P.placeAt({ d: P.upDir, h: 0 }, .035, -.12); P.sunTo(12); aim(V.rot(P.sunDir(), P.upDir, .9), -.12); P.setCruise(true); P.daySpeed = .01; return '구름 위'; },
  orbit(P){ P.placeAt({ d: P.upDir, h: 0 }, .9, -1.2); P.sunTo(25); P.setCruise(true); P.daySpeed = .02; return '궤도'; },
};
function tourTick(dt){
  if (!tour.on || app.busy || app.trans) return;
  tour.t += dt;
  const P = PlanetView;
  if (tour.phase === 'go'){
    const d = randomDestination(); tour.k = d.k; Sound.setWind(0);
    if (app.mode === 'galaxy') GalaxyView.focusStar(d.i, true);
    warpTo(d.i, d.k); tour.phase = 'arrive'; tour.t = 0;
  } else if (tour.phase === 'arrive'){
    if (app.mode === 'system' && tour.t > 3.5 && SystemView.ready()){ land(tour.k); tour.phase = 'landing'; tour.t = 0; }
  } else if (tour.phase === 'landing'){
    if (app.mode === 'planet' && P.ready() && P.stats().baked && tour.t > 6.5){ tour.phase = 'scenes'; tour.i = 0; tour.t = 1e9; }
  } else if (tour.phase === 'scenes' && tour.t > 13){
    if (!P.ready() || !P.stats().baked) return;
    const list = P.planet.type === 'gas' ? ['clouds', 'orbit'] : ['low', 'sunset', 'night', 'orbit'];
    if (tour.i >= list.length){ tour.phase = 'go'; return; }
    // cut between scenes through black, as a film would (the jump itself happens unseen)
    fadeTo(() => { if (!tour.on) return;
      while (tour.i < list.length){ const cap = TOUR_SCENES[list[tour.i++]](P); if (cap){ toast(`🎬 ${P.planet.name} · ${cap}`, 3500); tour.t = 0; return; } }
      tour.phase = 'go'; }, '#000', 700);
  }
}

// ───── overlay drawing (labels, markers) ─────
function drawOverlay(now, dt){
  octx.setTransform(dpr, 0, 0, dpr, 0, 0); octx.clearRect(0, 0, ov.width, ov.height);
  if (app.mode === 'planet' && !app.busy && PlanetView.ready()) PlanetView.drawWildlife(octx, dt, now/1000);   // part of the scene: shown in photo mode too
  if (document.body.classList.contains('photo') || app.busy) return;
  octx.font = '12px "Malgun Gothic", sans-serif'; octx.textBaseline = 'middle';
  if (app.mode === 'galaxy' && !app.trans){
    octx.fillStyle = 'rgba(127,211,255,.7)';
    for (const i of visitedHere()){ const s = GalaxyView.screenOf([galaxy.pos[i*3], galaxy.pos[i*3+1], galaxy.pos[i*3+2]]); if (s){ octx.fillRect(s[0] - 1, s[1] - 1, 3, 3); } }
    const mark = (i, strong) => {
      const s = GalaxyView.screenOf([galaxy.pos[i*3], galaxy.pos[i*3+1], galaxy.pos[i*3+2]]); if (!s) return;
      const st = getStar(i, galaxy), r = strong ? 13 + Math.sin(now/300)*2 : 10;
      octx.strokeStyle = strong ? 'rgba(127,211,255,.95)' : 'rgba(255,255,255,.55)'; octx.lineWidth = 1.3;
      octx.beginPath(); octx.arc(s[0], s[1], r, 0, TAU); octx.stroke();
      if (strong){ for (let a = 0; a < 4; a++){ const t = a*Math.PI/2 + now/2000; octx.beginPath(); octx.moveTo(s[0] + Math.cos(t)*(r+4), s[1] + Math.sin(t)*(r+4)); octx.lineTo(s[0] + Math.cos(t)*(r+9), s[1] + Math.sin(t)*(r+9)); octx.stroke(); } }
      octx.fillStyle = strong ? '#e9eef7' : 'rgba(233,238,247,.8)';
      octx.fillText(`${st.name}  ${st.cls}형 · 행성 ${st.planets.length}`, s[0] + r + 8, s[1]);
    };
    // neighbouring galaxies: a faint label under each, a ring when hovered or selected
    for (const g of GalaxyView.nearScreen()){
      const on = g.n.j === app.selGal, hv = g.n.j === app.hoverGal;
      if (g.x < -50 || g.y < -50 || g.x > innerWidth + 50 || g.y > innerHeight + 50) continue;
      if (on || hv){ octx.strokeStyle = on ? 'rgba(127,211,255,.9)' : 'rgba(255,255,255,.5)'; octx.lineWidth = 1.2; octx.beginPath(); octx.arc(g.x, g.y, g.r + 4 + (on ? Math.sin(now/300)*2 : 0), 0, TAU); octx.stroke(); }
      octx.fillStyle = on || hv ? 'rgba(233,238,247,.95)' : 'rgba(233,238,247,.5)'; octx.textAlign = 'center';
      octx.fillText(`${g.n.g.name} 은하`, g.x, g.y + g.r + 14);
      if (on || hv){ octx.fillStyle = 'rgba(233,238,247,.6)'; octx.fillText(`${g.n.g.label} · ${fmt(g.n.dist, 1)}백만 광년`, g.x, g.y + g.r + 30); }
      octx.textAlign = 'left';
    }
    for (const s of GalaxyView.nebScreen()){
      if (s.x < 0 || s.y < 0 || s.x > innerWidth || s.y > innerHeight) continue;
      const a = clamp((170 - s.d) / 60, 0, 1) * .75; octx.fillStyle = `rgba(255,190,215,${a})`; octx.strokeStyle = `rgba(255,190,215,${a*.7})`; octx.lineWidth = 1;
      octx.beginPath(); octx.arc(s.x, s.y, 5, 0, TAU); octx.stroke(); octx.fillText(s.n.name, s.x + 10, s.y);
    }
    if (GalaxyView.hover >= 0 && GalaxyView.hover !== GalaxyView.selected) mark(GalaxyView.hover, false);
    if (GalaxyView.selected >= 0) mark(GalaxyView.selected, true);
  }
  if (app.mode === 'system'){
    const s = app.star;
    s.planets.forEach((p, i) => {
      const sp = SystemView.screenOf(planetPos(p, SystemView.t)); if (!sp) return;
      const r = Math.max(6, SystemView.pxRadius(p.visR, sp[2]));
      const sel = i === SystemView.selected;
      if (sel || r < 60){
        octx.strokeStyle = sel ? 'rgba(127,211,255,.9)' : 'rgba(255,255,255,.25)'; octx.lineWidth = 1.2;
        octx.beginPath(); octx.arc(sp[0], sp[1], r + 6, 0, TAU); octx.stroke();
        octx.fillStyle = sel ? '#e9eef7' : 'rgba(233,238,247,.7)';
        octx.fillText(`${PLANET_TYPES[p.type].icon} ${p.name}${p.life === 3 ? ' · 문명' : ''}`, sp[0] + r + 12, sp[1]);
      }
    });
  }
  if (app.mode === 'planet'){
    const st = PlanetView.stats();
    if (st.altKm < PlanetView.planet.radiusKm*.25 && !tour.on){ const cx = innerWidth/2, cy = innerHeight/2; octx.strokeStyle = 'rgba(255,255,255,.35)'; octx.lineWidth = 1;
      octx.beginPath(); octx.moveTo(cx - 14, cy); octx.lineTo(cx - 5, cy); octx.moveTo(cx + 5, cy); octx.lineTo(cx + 14, cy); octx.moveTo(cx, cy - 4); octx.lineTo(cx, cy + 4); octx.stroke(); }
  }
}
function hud(){
  const H = $('hud');
  if (app.mode === 'galaxy') H.innerHTML = '드래그 회전 · 휠 확대 · 클릭 선택 · 더블클릭 워프<br>T 자동 투어 · B 즐겨찾기 · C 링크 복사';
  else if (app.mode === 'system') H.innerHTML = `드래그 회전 · 휠 확대 · 클릭 선택 · 더블클릭 착륙 · 숫자 키 행성 선택<br>시간 배속 <b>${SystemView.timeScale}×</b> ( [ / ] )`;
  else {
    const s = PlanetView.stats();
    const tod = s.sunElev > 8 ? '낮' : s.sunElev > -6 ? (s.sunElev > 0 ? '해질녘' : '박명') : '밤';
    const ns = s.lat >= 0 ? 'N' : 'S', ew = s.lon >= 0 ? 'E' : 'W';
    if (s.grav.on){
      const gv = s.grav, ratio = 1 / gv.g;
      const cmp = ratio > 1.15 ? `지구보다 <b>${fmt(ratio, 1)}배 높게</b> 뜀` : ratio < 0.85 ? `지구보다 <b>${fmt(gv.g, 1)}배 무거움</b>` : '지구와 비슷';
      H.innerHTML = `🪂 <b>중력 체험</b>${gv.inWater ? ' · <b>🌊 수면 부유 중</b>' : ''} · <b>${fmt(gv.g, 2)} g</b> (${fmt(gv.ms2, 2)} m/s²) · ${cmp}<br>` +
        `높이 <b>${fmt(gv.y, 1)} m</b> · 속도 <b>${fmt(gv.vy, 1)} m/s</b> · 예상 ${fmt(gv.expAir, 2)}s / ${fmt(gv.expPeak, 2)}m` +
        (gv.lastAir > 0 ? ` · 직전 <b>${fmt(gv.lastAir, 2)}s</b> (${fmt(gv.peakH, 2)}m)` : '') +
        `<br>Space 점프 · WASD 이동 · Q/E·휠 비행 복귀`;
    } else {
      H.innerHTML = `고도 <b>${s.altKm > 1000 ? fmt(s.altKm) : fmt(s.altKm, 1)} km</b> · ${fmt(Math.abs(s.lat), 1)}°${ns} ${fmt(Math.abs(s.lon), 1)}°${ew} · 태양 <b>${fmt(s.sunElev)}°</b> (${tod})${s.cruise ? ' · <b>자동 비행</b>' : ''}<br>` +
        `WASD 비행 · Q/E 고도 · Space 중력 체험 · 해상도 ${Math.round(s.scale*100)}%`;
    }
  }
}

// ───── input ─────
const keys = { any:false };
let drag = null, lastClick = { t:0, x:0, y:0 }, hoverT = 0;
canvas.addEventListener('contextmenu', e => e.preventDefault());
// touch: two fingers pinch to zoom (one finger drags, a double tap acts as a double click)
const touches = new Map(); let pinch = null;
const touchDist = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
function zoomBy(f){ if (app.trans || app.busy) return; if (app.mode === 'galaxy') GalaxyView.zoom(f); else if (app.mode === 'system') SystemView.zoom(f); else PlanetView.wheel(f); }
canvas.addEventListener('pointerdown', e => { stopTour();
  touches.set(e.pointerId, { x:e.clientX, y:e.clientY });
  if (touches.size === 2){ pinch = touchDist(); drag = null; PlanetView.release(); return; }
  if (touches.size > 2) return;
  drag = { x:e.clientX, y:e.clientY, sx:e.clientX, sy:e.clientY, moved:false }; canvas.setPointerCapture(e.pointerId); });
const endTouch = e => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
canvas.addEventListener('pointercancel', e => { endTouch(e); drag = null; PlanetView.release(); });
canvas.addEventListener('pointermove', e => {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, { x:e.clientX, y:e.clientY });
  if (pinch && touches.size === 2){ const d = touchDist(); if (d > 10) zoomBy(Math.pow(pinch / d, app.mode === 'planet' ? 1.6 : 1)); pinch = d; return; }
  if (drag){
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) drag.moved = true;
    if (drag.moved && !app.trans && !app.busy){
      if (app.mode === 'galaxy') GalaxyView.orbit(dx, dy); else if (app.mode === 'system') SystemView.orbit(dx, dy); else PlanetView.drag(dx, dy);
    }
  } else if (app.mode === 'galaxy' && !app.trans && performance.now() - hoverT > 70){ hoverT = performance.now(); GalaxyView.hover = GalaxyView.pick(e.clientX, e.clientY);
    const ng = GalaxyView.hover < 0 ? GalaxyView.pickNear(e.clientX, e.clientY) : null; app.hoverGal = ng ? ng.j : -1;
    canvas.style.cursor = GalaxyView.hover >= 0 || ng ? 'pointer' : 'default'; }
  else if (app.mode === 'system'){ canvas.style.cursor = SystemView.pick(e.clientX, e.clientY) >= 0 ? 'pointer' : 'default'; }
});
canvas.addEventListener('pointerup', e => {
  endTouch(e);
  if (!drag) return; const moved = drag.moved; drag = null; PlanetView.release(); if (moved || app.trans || app.busy) return;
  const now = performance.now(), dbl = now - lastClick.t < 320 && Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) < 10;
  lastClick = { t: dbl ? 0 : now, x: e.clientX, y: e.clientY };
  if (app.mode === 'galaxy'){
    const nb = GalaxyView.pickNeb(e.clientX, e.clientY), i = GalaxyView.pick(e.clientX, e.clientY, 18);
    if (nb >= 0 && (i < 0 || GalaxyView.pick(e.clientX, e.clientY, 6) < 0)) return flyNebula(nb);
    if (dbl && i >= 0) return warpTo(i);
    if (i >= 0){ app.selGal = -1; GalaxyView.focusStar(i); Sound.blip(740); }
    else { const ng = GalaxyView.pickNear(e.clientX, e.clientY); if (ng){ if (dbl) return jumpGalaxy(ng.j); app.selGal = ng.j; GalaxyView.selected = -1; Sound.blip(520); } }
    panel();
  } else if (app.mode === 'system'){
    const k = SystemView.pick(e.clientX, e.clientY);
    if (dbl && k >= 0) return land(k);
    if (k >= 0){ SystemView.select(k); Sound.blip(660); panel(); }
  } else if (dbl){ if (PlanetView.diveTo(e.clientX, e.clientY)) { Sound.whoosh(); toast('지정한 지점으로 하강합니다'); } }
});
canvas.addEventListener('wheel', e => { e.preventDefault(); stopTour(); if (app.trans || app.busy) return;
  const f = Math.exp(clamp(e.deltaY, -200, 200) * .0012);
  if (app.mode === 'galaxy') GalaxyView.zoom(f); else if (app.mode === 'system') SystemView.zoom(f); else PlanetView.wheel(Math.exp(clamp(e.deltaY, -200, 200)*.002)); }, { passive:false });
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if ('wasdqe'.includes(k) && k.length === 1){ keys[k] = true; keys.any = true; }
  if (e.key === 'Shift') keys.shift = true;
  if ($('log').classList.contains('on')){ if (k === 'escape' || k === 'l') $('log').classList.remove('on'); return; }
  if (tour.on && k !== 't' && k !== 'h' && k !== 'm' && k !== 'p'){ stopTour(); if (k === 'escape') return; }
  if (k === 't'){ tour.on ? stopTour() : startTour(); return; }
  if (app.trans || app.busy) return;
  if (k === 'b') addFav();
  else if (k === 'c') copyLink();
  else if (k === 'g') $('bQual').click();
  else if (k === 'h') document.body.classList.toggle('photo');
  else if (k === 'm') $('bSound').click();
  else if (k === 'l') $('bLog').click();
  else if (k === 'r' && app.mode !== 'planet') $('bRandom').click();
  else if (k === 'p'){ const a = document.createElement('a'); a.download = 'byeolbada.png'; a.href = canvas.toDataURL('image/png'); a.click(); }
  else if (app.mode === 'galaxy'){
    if (k === 'enter' && app.selGal >= 0) jumpGalaxy(app.selGal);
    else if (k === 'enter' && GalaxyView.selected >= 0) warpTo(GalaxyView.selected);
    if (k === 'escape'){ app.selGal = -1; GalaxyView.resetView(); panel(); }
  } else if (app.mode === 'system'){
    if (k === 'enter' && SystemView.selected >= 0) land(SystemView.selected);
    else if (k === 'escape' || k === 'backspace'){ if (SystemView.selected >= 0){ SystemView.select(-1); panel(); } else toGalaxy(); }
    else if (/^[1-9]$/.test(k) && +k <= app.star.planets.length){ SystemView.select(+k - 1); Sound.blip(660); panel(); }
    else if (k === '[' || k === ']'){ const steps = [0, .25, 1, 4, 16, 64]; let i = steps.indexOf(SystemView.timeScale); i = clamp(i + (k === ']' ? 1 : -1), 0, steps.length - 1); SystemView.timeScale = steps[i]; }
  } else {
    if (k === 'escape' || k === 'backspace'){ if (PlanetView.gravOn){ PlanetView.setGravity(false); panel(); } else backToSystem(); }
    else if (k === 'f'){ PlanetView.toggleCruise(); panel(); }
    else if (e.code === 'Space'){ e.preventDefault(); const wasOn = PlanetView.gravOn; if (PlanetView.jump() && !wasOn){ const p = app.star.planets[app.k]; toast(`🪂 중력 체험 · ${fmt(p.gravity, 2)} g (Space 점프 · Q/E/Esc 해제)`); panel(); } }
  }
});
addEventListener('keyup', e => { const k = e.key.toLowerCase(); if (k in keys) keys[k] = false; if (e.key === 'Shift') keys.shift = false;
  keys.any = ['w','a','s','d','q','e'].some(x => keys[x]); });
addEventListener('blur', () => { for (const k of Object.keys(keys)) keys[k] = false; });

$('bRandom').onclick = () => { if (app.trans || app.busy) return; const d = randomDestination(); toast('생명의 흔적이 있는 항성계로 향합니다'); warpTo(d.i, d.k); };
$('bPhoto').onclick = () => document.body.classList.toggle('photo');
// photo mode: exposure (EV) and field of view on planets; the panel fades out when the mouse rests
{ const ev = $('pcEV'), fov = $('pcFov'), pc = $('photoCtl'); let idleT = 0;
  const show = () => { ev.value = PlanetView.ev; fov.value = Math.round(PlanetView.fovDeg);
    $('pcEVo').textContent = (PlanetView.ev > 0 ? '+' : '') + PlanetView.ev.toFixed(1); $('pcFovo').textContent = Math.round(PlanetView.fovDeg) + '°'; };
  ev.oninput = () => { PlanetView.ev = +ev.value; show(); }; fov.oninput = () => { PlanetView.fovDeg = +fov.value; show(); };
  $('pcReset').onclick = () => { PlanetView.ev = 0; PlanetView.fovDeg = 60; show(); };
  const wake = () => { pc.classList.remove('idle'); clearTimeout(idleT); idleT = setTimeout(() => pc.classList.add('idle'), 2500); };
  pc.classList.add('idle'); addEventListener('pointermove', wake); addEventListener('keydown', wake);
  pc.addEventListener('pointerdown', e => e.stopPropagation()); pc.addEventListener('wheel', e => e.stopPropagation());
  show(); }
$('bSound').onclick = () => { Sound.start(); $('bSound').textContent = Sound.toggle() ? '🔊' : '🔇'; };
$('bTour').onclick = () => tour.on ? stopTour() : startTour();
$('bFav').onclick = addFav;
$('bLink').onclick = copyLink;
$('bQual').onclick = () => { qi = (qi + 1) % QUALITY.length; try { localStorage.setItem(Q_KEY, qi); } catch {} applyQuality(true); };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
function renderLog(){
  const favHtml = favs.length ? '<h4>★ 즐겨찾기</h4>' + favs.map((f, i) => `<div class="row fav" data-f="${i}"><span>${f.icon}</span><span class="nm">${esc(f.name)}<br><small>${GALAXIES[f.g || 0].name} 은하 · ${new Date(f.t).toLocaleDateString('ko-KR')}</small></span>
      <span class="acts"><button data-act="ren" title="이름 바꾸기">✎</button><button data-act="del" title="지우기">✕</button></span></div>`).join('') + '<h4>착륙 기록</h4>' : '';
  $('logList').innerHTML = favHtml + (log.length ? log.map((e, i) => `<div class="row" data-i="${i}"><span>${PLANET_TYPES[e.type].icon}</span><span>${e.name}<br><small>${GALAXIES[e.g || 0].name} 은하 · ${PLANET_TYPES[e.type].label} · 생명: ${LIFE[e.life]}</small></span><small>${new Date(e.t).toLocaleDateString('ko-KR')}</small></div>`).join('')
    : '<p style="color:var(--dim)">아직 착륙한 행성이 없습니다.</p>');
  $('logList').querySelectorAll('.row.fav').forEach(el => {
    const i = +el.dataset.f;
    el.onclick = ev => {
      const act = ev.target.dataset && ev.target.dataset.act;
      if (act === 'del'){ ev.stopPropagation(); favs.splice(i, 1); saveFavs(); return renderLog(); }
      if (act === 'ren'){ ev.stopPropagation(); const nm = el.querySelector('.nm'); nm.innerHTML = `<input maxlength="60" value="${esc(favs[i].name)}">`;
        const inp = nm.querySelector('input'); inp.focus(); inp.select(); inp.onclick = e2 => e2.stopPropagation();
        const commit = () => { const v = inp.value.trim(); if (v) favs[i].name = v; saveFavs(); renderLog(); };
        inp.onkeydown = e2 => { if (e2.key === 'Enter') commit(); else if (e2.key === 'Escape') renderLog(); e2.stopPropagation(); }; inp.onblur = commit; return; }
      if (ev.target.tagName === 'INPUT') return;
      openLink(favs[i].link);
    };
  });
  $('logList').querySelectorAll('.row[data-i]').forEach(el => el.onclick = () => { const e = log[+el.dataset.i]; $('log').classList.remove('on');
    if ((e.g || 0) !== GALAXY_INDEX){ if (app.mode !== 'galaxy' || app.trans || app.busy) return toast('다른 은하의 기록입니다. 은하 화면에서 다시 눌러 주세요.');
      switchGalaxy(e.g || 0); crumb(); }
    warpTo(e.s, e.k); });
}
$('bLog').onclick = () => { renderLog(); $('log').classList.add('on'); };
$('logClose').onclick = () => $('log').classList.remove('on');
$('start').onclick = () => { $('intro').classList.add('gone'); document.body.classList.remove('title'); Sound.start(); Sound.setMood(GALAXY_SEED); crumb(); panel(); };

// ───── GPU context loss (driver reset, sleep, too many tabs): remember the view as a link and reopen it ─────
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault(); if (app.lost) return; app.lost = true; stopTour(true);
  let link = ''; try { link = currentLink(); } catch {}
  toast('GPU가 초기화되었습니다. 보던 장면으로 곧 돌아갑니다…', 8000);
  if (!window.__bbNoReload) setTimeout(() => openLink(link || 'auto'), 1800);      // (the flow test switches the reload off)
});

// ───── loop ─────
let last = performance.now(), hudT = 0;
let frameErr = null;
function frame(now){
  if (app.lost){ requestAnimationFrame(frame); return; }
  try { frameBody(now); }
  catch (e){ if (!frameErr){ frameErr = e; const el = $('err'); el.style.display = 'block'; el.textContent += 'frame: ' + (e.stack || e.message) + '\n'; } }
  requestAnimationFrame(frame);
}
function frameBody(now){
  const dt = clamp((now - last)/1000, 0, .1), ft = now - last; last = now;
  app.ft = app.ft ? lerp(app.ft, ft, .1) : ft;                    // smoothed frame time (ms), read by the test tools
  const time = now/1000;
  if (app.trans){ app.trans.t += dt; }
  tourTick(dt);
  if (document.body.classList.contains('planet') !== (app.mode === 'planet')) document.body.classList.toggle('planet', app.mode === 'planet');
  if (app.mode === 'galaxy'){ GalaxyView.update(dt); GalaxyView.render(time);
    if (GalaxyView.lensOn && GalaxyView.coreDist < 6 && !app.bhSeen){ app.bhSeen = true; toast(`${GALAXY_NAME} 은하 중심의 초대질량 블랙홀입니다. 뒤쪽 별빛이 휘어 고리처럼 보이고, 강착 원반의 다가오는 쪽이 더 밝게 빛납니다.`, 6500); }
    introA = $('intro').classList.contains('gone') ? Math.max(0, introA - dt/1.2) : 1;
    if (introA > 0){ gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.useProgram(P_dim.p); setU(P_dim, { uA: introA }); drawFull(); gl.disable(gl.BLEND); } }
  else if (app.mode === 'system'){ SystemView.update(dt); SystemView.render(time); }
  else {
    PlanetView.update(dt, keys); PlanetView.render(time); PlanetView.adapt(ft);
    const p = PlanetView.planet, alt = PlanetView.altitude();
    Sound.setWind(p.vis.atmDen > 0 ? clamp(1 - alt/.03, 0, 1) * Math.min(1, p.vis.atmDen) : 0, 300 + 500*clamp(1 - alt/.02, 0, 1));
    Sound.tick(dt, p.life === 3);
  }
  Sound.ambience(dt, app.mode === 'planet' ? PlanetView.ambience() : null);
  { const gx = app.mode === 'galaxy' && !app.trans; Sound.space(dt, gx && GalaxyView.lensOn ? smoothstep(12, 1.5, GalaxyView.coreDist) : 0, gx ? GalaxyView.nebK : 0, GalaxyView.nebSeed); }
  if (app.trans){
    const u = clamp(app.trans.t / app.trans.dur, 0, 1);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.useProgram(P_warp.p);
    setU(P_warp, { uT: u, uAspect: canvas.width/canvas.height, uTint: app.warpTint }); drawFull(); gl.disable(gl.BLEND);
    if (u >= 1) finishWarp();
  }
  drawOverlay(now, dt);
  hudT -= dt; if (hudT <= 0){ hud(); hudT = .2;
    const waiting = (app.mode === 'planet' && !PlanetView.ready()) || (app.mode === 'system' && !SystemView.ready());
    if (waiting) $('hud').innerHTML = '행성 셰이더를 GPU에서 컴파일하는 중입니다… (행성 종류마다 처음 한 번, 5~20초)<br>' + $('hud').innerHTML; }
}

// ───── deep links (also used by the test harness): #auto&s=IDX  or  #auto&p=IDX,K[,alt][&sun=angle][&at=lat,lon][&pitch=][&sunadd=] ─────
(function route(){
  const q = new URLSearchParams(location.hash.slice(1));
  if (!q.has('auto')) { crumb(); panel(); return; }
  $('intro').classList.add('gone'); document.body.classList.remove('title'); introA = 0;
  if (q.has('gal')){ switchGalaxy(clamp(+q.get('gal') | 0, 0, GALAXIES.length - 1)); GalaxyView.cam.dist = GAL.view || 230; }
  if (q.has('s')){ const s = getStar(+q.get('s'), galaxy); app.mode = 'system'; app.star = s; SystemView.enter(s, { planet: q.has('k') ? +q.get('k') : -1, time: +(q.get('t') || 0) }); }
  if (q.has('p')){ const [i, k, alt] = q.get('p').split(',').map(Number); const s = getStar(i, galaxy); app.mode = 'planet'; app.star = s; app.k = k;
    SystemView.enter(s, { planet: k }); PlanetView.enter(s, s.planets[k], { alt: alt || undefined, sunAng: q.has('sun') ? +q.get('sun') : undefined, pitch: q.has('pitch') ? +q.get('pitch') : undefined, at: q.has('at') ? q.get('at').split(',').map(Number) : undefined, head: q.has('hd') ? +q.get('hd') : undefined }); }
  if (q.has('g')){ const i = +q.get('g'); GalaxyView.focusStar(i, q.has('close')); }
  if (q.has('gd')){ const c = GalaxyView.cam, [d, pt, yw] = q.get('gd').split(',').map(Number); c.dist = c.tDist = d; if (pt != null && !isNaN(pt)) c.pitch = c.tPitch = pt; if (yw != null && !isNaN(yw)) c.yaw = c.tYaw = yw; }
  if (q.has('scale')){ PlanetView.scale = +q.get('scale'); PlanetView.lockScale = true; }
  if (q.has('sunadd')) PlanetView.sunAng += +q.get('sunadd');
  crumb(); panel();
})();
window.__app = { flyNebula, app, tour, startTour, stopTour, currentLink, addFav, get favs(){ return favs; }, applyQuality, get quality(){ return qi; }, set quality(v){ qi = v; applyQuality(); }, get galaxy(){ return galaxy; }, getStar, jumpGalaxy, switchGalaxy, GalaxyView, SystemView, PlanetView, warpTo, randomDestination, frame };
requestAnimationFrame(frame);
