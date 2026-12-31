"use strict";
// ───────────── procedural universe: galaxy → stars → planets ─────────────
// The local group: several galaxies, each with its own seed, shape and stellar population.
// kind: barred | grand (two-armed grand design) | flocc (flocculent, many short arms) | ellip | ring | irr (irregular dwarf)
const GALAXIES = [
  { name:'아스테리아', seed:7215, kind:'barred', count:120000, label:'막대 나선은하', size:'약 10만 광년', arms:4, pitch:.24,
    bulge:[1,.8,.55], band:[1,1,1,1], tint:[.6,.75,1], note:'별바다의 고향 은하. 네 개의 나선팔을 따라 젊은 별과 성운이 빛납니다.' },
  { name:'벨로라', seed:3301, kind:'grand', count:140000, label:'대형 나선은하', size:'약 15만 광년', view:290, arms:2, pitch:.2,
    bulge:[1,.85,.62], band:[.9,.95,1.15,.85], tint:[.55,.7,1], note:'두 개의 거대한 팔이 은하 전체를 감싸는 웅장한 나선은하입니다. 팔에는 분홍빛 성운이 가득합니다.' },
  { name:'카르테온', seed:9127, kind:'ellip', count:130000, label:'거대 타원은하', size:'약 20만 광년', view:330,
    bulge:[1,.72,.45], band:[1.25,.9,.6,.22], tint:[1,.75,.45], note:'늙고 붉은 별들이 거대한 공 모양으로 모인 은하. 가스가 거의 없어 새로운 별이 태어나지 않습니다.' },
  { name:'시렌', seed:5519, kind:'ring', count:100000, label:'고리 은하', size:'약 12만 광년',
    bulge:[1,.78,.5], band:[.8,.95,1.3,1.4], tint:[.5,.75,1], note:'오래전 다른 은하와 충돌한 흔적. 중심핵을 푸른 별들의 고리가 둘러싸고 있습니다.' },
  { name:'미라도', seed:8871, kind:'flocc', count:110000, label:'솜털 나선은하', size:'약 8만 광년', arms:9, pitch:.42,
    bulge:[1,.86,.66], band:[1,1,1.05,1.1], tint:[.65,.8,1], note:'짧게 끊긴 나선 조각들이 솜털처럼 흩어진 은하입니다.' },
  { name:'노바엘', seed:6043, kind:'irr', count:45000, label:'불규칙 왜소은하', size:'약 2만 광년', view:120,
    bulge:[.7,.75,1], band:[.9,1,1.3,.5], tint:[.6,.85,1], note:'뚜렷한 모양 없이 별 형성 영역이 곳곳에서 타오르는 작은 은하입니다.' },
];
let GALAXY_INDEX = 0, GAL = GALAXIES[0];
let GALAXY_SEED = GAL.seed, GALAXY_NAME = GAL.name, STAR_COUNT = GAL.count;
function setGalaxy(g){
  GALAXY_INDEX = g; GAL = GALAXIES[g];
  GALAXY_SEED = GAL.seed; GALAXY_NAME = GAL.name; STAR_COUNT = GAL.count;
  starCache.clear();
}
// where the other galaxies appear in this one's sky: a fixed direction, apparent size, inclination and distance per pair
function neighbours(g){
  const out = [];
  GALAXIES.forEach((o, j) => {
    if (j === g) return;
    const r = mulberry32(hashInt(Math.min(GALAXIES[g].seed, o.seed), Math.max(GALAXIES[g].seed, o.seed), 31));
    const dist = 1.2 + r()*3.4;                                          // million light years
    const rr = mulberry32(hashInt(GALAXIES[g].seed, o.seed, 32));
    const el = -(.1 + rr()*.32), az = rr()*TAU;     // a little below the horizon: in the upper part of the default view, above the disc
    const dir = V.norm([Math.cos(el)*Math.cos(az), Math.sin(el), Math.cos(el)*Math.sin(az)]);
    const size = clamp(.05 * (o.count/100000) ** .5 * 2.2 / dist, .028, .085) * (o.kind === 'irr' ? .8 : 1);
    out.push({ j, g: o, dir, dist, size, incl: .25 + rr()*.7, pa: rr()*Math.PI });
  });
  return out;
}

const CLASSES = ['O','B','A','F','G','K','M'];
const CLASS_INFO = {
  O:{ t:[30000,42000], L:[30000,400000], R:[6.6,12], label:'청색 초거성', size:3.2, bright:2.2 },
  B:{ t:[10000,30000], L:[25,30000],     R:[1.8,6.6], label:'청백색 거성', size:2.4, bright:1.7 },
  A:{ t:[7500,10000],  L:[5,25],         R:[1.4,1.8], label:'백색 주계열성', size:1.7, bright:1.25 },
  F:{ t:[6000,7500],   L:[1.5,5],        R:[1.15,1.4],label:'황백색 주계열성', size:1.4, bright:1.0 },
  G:{ t:[5200,6000],   L:[0.6,1.5],      R:[0.96,1.15],label:'황색 왜성', size:1.25, bright:.9 },
  K:{ t:[3700,5200],   L:[0.08,0.6],     R:[0.7,0.96],label:'주황색 왜성', size:1.05, bright:.7 },
  M:{ t:[2400,3700],   L:[0.0008,0.08],  R:[0.1,0.7], label:'적색 왜성', size:.85, bright:.5 },
};

const SYL = ['아','카','리','온','벨','라','시','도','르','마','네','오','타','루','스','엘','미','노','바','렌','젠','키','소','페','하','이','세','론','델','나','레','토','유','안','칼','펠','브','모','에','고'];
function starName(i){
  const r = mulberry32(hashInt(GALAXY_SEED, i, 77)), n = r() < .55 ? 2 : 3;
  let s = ''; for (let k = 0; k < n; k++) s += pick(r, SYL);
  const L = 'ABCDEFGHJKLMNPRSTUVXZ';
  return { name: s, cat: `${L[Math.floor(r()*L.length)]}${L[Math.floor(r()*L.length)]}-${1000 + (i % 9000)}` };
}

// ───── galaxy: positions/colours for all stars (rendered as points) ─────
function buildGalaxy(){
  const r = mulberry32(GALAXY_SEED), K = GAL.kind;
  const pos = new Float32Array(STAR_COUNT*3), col = new Float32Array(STAR_COUNT*3), size = new Float32Array(STAR_COUNT), cls = new Uint8Array(STAR_COUNT);
  const ARMS = GAL.arms || 4, PITCH = Math.tan(GAL.pitch || 0.24), R0 = 5;
  // irregular dwarf: star-forming clumps scattered through a lumpy ellipsoid
  const clumps = [];
  if (K === 'irr') for (let c = 0; c < 14; c++) clumps.push([gauss(r)*16, gauss(r)*5, gauss(r)*11, 2.5 + r()*6]);
  const RING = 58;
  for (let i = 0; i < STAR_COUNT; i++){
    let x, y, z, young;
    const u = r();
    if (K === 'ellip'){
      // Hernquist profile in a triaxial ellipsoid; every star old
      const s = Math.sqrt(r()*.826), rad = 13 * s / (1 - s), th = r()*TAU, ph = Math.acos(2*r() - 1);
      x = rad*Math.sin(ph)*Math.cos(th); z = rad*Math.sin(ph)*Math.sin(th)*.78; y = rad*Math.cos(ph)*.6;
      young = u < .015 ? .3 : 0;
    } else if (K === 'ring'){
      if (u < .22){ const rad = Math.abs(gauss(r))*6 + .2, th = r()*TAU, ph = Math.acos(2*r() - 1);
        x = rad*Math.sin(ph)*Math.cos(th); z = rad*Math.sin(ph)*Math.sin(th); y = rad*Math.cos(ph)*.8; young = 0; }
      else if (u < .86){ const th = r()*TAU, rad = RING + gauss(r)*(3 + 2.5*Math.abs(Math.sin(th*3 + 1))) + Math.sin(th*5)*2;
        x = rad*Math.cos(th); z = rad*Math.sin(th); y = gauss(r)*1.2; young = 1; }
      else { const rad = 8 + r()*90, th = r()*TAU; x = rad*Math.cos(th); z = rad*Math.sin(th); y = gauss(r)*2.5; young = .3; }
    } else if (K === 'irr'){
      if (u < .62){ const c = clumps[Math.floor(r()*clumps.length)]; x = c[0] + gauss(r)*c[3]; y = c[1] + gauss(r)*c[3]*.6; z = c[2] + gauss(r)*c[3]; young = 1; }
      else { x = gauss(r)*17; y = gauss(r)*6; z = gauss(r)*11; young = .3; }
    } else if (u < (K === 'grand' ? .16 : K === 'flocc' ? .08 : .12)){ // bulge (+ bar for the barred spiral)
      const rad = Math.abs(gauss(r)) * 9 + .3, th = r()*TAU, ph = Math.acos(2*r() - 1);
      x = rad*Math.sin(ph)*Math.cos(th)*1.6; z = rad*Math.sin(ph)*Math.sin(th)*.8; y = rad*Math.cos(ph)*.55;
      if (K !== 'barred'){ x /= 1.6; z /= .8; }
      const bar = .42; const xx = x*Math.cos(bar) - z*Math.sin(bar), zz = x*Math.sin(bar) + z*Math.cos(bar); x = xx; z = zz;
      young = 0;
    } else if (K === 'flocc'){
      // flocculent: many short, broken arm segments
      const rad = Math.min(100, R0 + -Math.log(1 - r()*.995) * 24);
      let th;
      if (r() < .66){ const arm = Math.floor(r()*ARMS), seg = Math.floor(rad/9);
        th = arm*TAU/ARMS + Math.log(rad/R0)/PITCH + (hashInt(GALAXY_SEED, arm, seg) % 1000)/1000*1.2 + gauss(r)*(.09 + 2.5/rad); young = 1; }
      else { th = r()*TAU; young = .3; }
      x = rad*Math.cos(th); z = rad*Math.sin(th); y = gauss(r) * (.5 + rad*.01) * (young ? .8 : 1.6);
      x += gauss(r)*1.4; z += gauss(r)*1.4;
    } else if (K === 'grand'){
      const rad = Math.min(140, R0 + 2 + -Math.log(1 - r()*.995) * 36);
      let th;
      if (r() < .82){ const arm = Math.floor(r()*ARMS); th = arm*TAU/ARMS + Math.log(rad/R0)/PITCH + gauss(r)*(.08 + 2.6/rad); young = 1; }
      else { th = r()*TAU; young = .3; }
      x = rad*Math.cos(th); z = rad*Math.sin(th); y = gauss(r) * (.6 + rad*.01) * (young ? .7 : 1.6);
      x += gauss(r)*1.1; z += gauss(r)*1.1;
    } else { // barred spiral (the home galaxy; its random draws must stay in this order so star indices keep their stars)
      const rad = Math.min(118, R0 + -Math.log(1 - r()*.995) * 31);
      let th;
      if (r() < .74){ const arm = Math.floor(r()*ARMS); th = arm*TAU/ARMS + Math.log(rad/R0)/PITCH + gauss(r)*(.11 + 3.5/rad); young = 1; }
      else { th = r()*TAU; young = .3; }
      x = rad*Math.cos(th); z = rad*Math.sin(th); y = gauss(r) * (.6 + rad*.012) * (young ? .8 : 1.6);
      x += gauss(r)*1.2; z += gauss(r)*1.2;
    }
    // class distribution: arms are young (more O/B/A), bulge old (K/M)
    const c = young >= 1 ? pickW(r, [[0,.012],[1,.07],[2,.11],[3,.15],[4,.2],[5,.22],[6,.24]])
                         : pickW(r, [[0,.001],[1,.01],[2,.04],[3,.1],[4,.22],[5,.33],[6,.3]]);
    cls[i] = c;
    const info = CLASS_INFO[CLASSES[c]], t = lerp(info.t[0], info.t[1], r());
    const rgb = kelvinRGB(t), b = info.bright * (.6 + r()*.6) * (young >= 1 ? 1.35 : young > 0 ? .8 : .5);
    pos.set([x, y, z], i*3); col.set([rgb[0]*b, rgb[1]*b, rgb[2]*b], i*3);
    size[i] = info.size * (.7 + r()*.6);
  }
  // nebulae: glowing gas along the arms
  const spiral = K === 'barred' || K === 'grand' || K === 'flocc';
  const armTh = (rad, arm) => arm*TAU/ARMS + Math.log(rad/R0)/PITCH + (K === 'flocc' ? (hashInt(GALAXY_SEED, arm, Math.floor(rad/9)) % 1000)/1000*1.2 : 0);
  const NEB = spiral ? (K === 'grand' ? 3200 : 2600) : K === 'ring' ? 2200 : K === 'irr' ? 1500 : 0;
  const npos = new Float32Array(NEB*3), ncol = new Float32Array(NEB*3), nsize = new Float32Array(NEB);
  for (let i = 0; i < NEB; i++){
    let x, y, z;
    if (spiral){
      const rad = Math.min(K === 'grand' ? 130 : 105, R0 + 4 + -Math.log(1 - r()*.99) * (K === 'grand' ? 32 : 26)), arm = Math.floor(r()*ARMS);
      const th = armTh(rad, arm) + gauss(r)*.13 + .08;
      x = rad*Math.cos(th) + gauss(r)*2; z = rad*Math.sin(th) + gauss(r)*2; y = gauss(r)*.5;
    } else if (K === 'ring'){
      const th = r()*TAU, rad = RING + gauss(r)*3 + Math.sin(th*5)*2; x = rad*Math.cos(th); z = rad*Math.sin(th); y = gauss(r)*.6;
    } else {
      const c = clumps[Math.floor(r()*clumps.length)]; x = c[0] + gauss(r)*c[3]*.8; y = c[1] + gauss(r)*c[3]*.4; z = c[2] + gauss(r)*c[3]*.8;
    }
    const pink = K === 'grand' ? .7 : K === 'irr' ? .4 : .55;
    const kind = r(), c = kind < pink ? [1.0,.32,.45] : kind < pink + .25 ? [.35,.55,1.0] : [.95,.7,.45];
    const a = .05 + r()*.07;
    npos.set([x, y, z], i*3); ncol.set([c[0]*a, c[1]*a, c[2]*a], i*3); nsize[i] = 3 + r()*9;
  }
  // dust lanes slightly inside the arms (inside the ring; patchy in the dwarf; none in the elliptical)
  const DUST = spiral ? 3400 : K === 'ring' ? 1600 : K === 'irr' ? 900 : 0, dpos = new Float32Array(DUST*3), dsize = new Float32Array(DUST);
  for (let i = 0; i < DUST; i++){
    if (spiral){
      const rad = Math.min(100, R0 + 3 + -Math.log(1 - r()*.99) * 22), arm = Math.floor(r()*ARMS);
      const th = armTh(rad, arm) - .16 + gauss(r)*.1;
      dpos.set([rad*Math.cos(th) + gauss(r)*1.5, gauss(r)*.35, rad*Math.sin(th) + gauss(r)*1.5], i*3);
    } else if (K === 'ring'){ const th = r()*TAU, rad = RING - 4 + gauss(r)*1.5; dpos.set([rad*Math.cos(th), gauss(r)*.4, rad*Math.sin(th)], i*3); }
    else { const c = clumps[Math.floor(r()*clumps.length)]; dpos.set([c[0] + gauss(r)*c[3]*1.3, c[1] + gauss(r)*c[3]*.3, c[2] + gauss(r)*c[3]*1.3], i*3); }
    dsize[i] = 2 + r()*6;
  }
  // landmark nebulae: a few named clouds you can fly into (emission and reflection nebulae in the arms, planetary nebulae
  // around dying stars anywhere, which is all an old elliptical has)
  const lm = [], rl = mulberry32(hashInt(GALAXY_SEED, 5, 55)), KINDS = ['발광 성운', '반사 성운', '행성상 성운'];
  for (let n = 0; n < 7; n++){
    const kind = !NEB ? 2 : n < 3 ? 0 : n < 5 ? 1 : 2, i = Math.floor(rl() * (kind === 2 || !NEB ? STAR_COUNT : NEB)), src = kind === 2 || !NEB ? pos : npos;
    let nm = ''; for (let k = 0, m = rl() < .5 ? 2 : 3; k < m; k++) nm += pick(rl, SYL);
    lm.push({ pos: [src[i*3], src[i*3+1], src[i*3+2]], kind, label: KINDS[kind], R: kind === 2 ? .35 + rl()*.25 : .9 + rl()*.9, seed: rl()*100, name: nm + ' 성운' });
  }
  return { pos, col, size, cls, npos, ncol, nsize, dpos, dsize, lm };
}

// ───── star systems ─────
const PLANET_TYPES = {
  terra:  { label:'온대 행성',   icon:'🌍' },
  ocean:  { label:'바다 행성',   icon:'🌊' },
  desert: { label:'사막 행성',   icon:'🏜️' },
  ice:    { label:'얼음 행성',   icon:'🧊' },
  lava:   { label:'용암 행성',   icon:'🌋' },
  barren: { label:'암석 행성',   icon:'🌑' },
  gas:    { label:'가스 거성',   icon:'🪐' },
};
const TYPE_ID = { terra:0, ocean:1, desert:2, ice:3, lava:4, barren:5, gas:6 };
const LIFE = ['없음','미생물','복잡한 생태계','문명'];
const ROMAN = 'bcdefghij';

const starCache = new Map();
function getStar(i, galaxy){
  if (starCache.has(i)) return starCache.get(i);
  const r = mulberry32(hashInt(GALAXY_SEED, i, 1));
  const cl = CLASSES[galaxy.cls[i]], info = CLASS_INFO[cl];
  const f = r(), temp = lerp(info.t[0], info.t[1], f), L = Math.exp(lerp(Math.log(info.L[0]), Math.log(info.L[1]), f)), R = lerp(info.R[0], info.R[1], f);
  const nm = starName(i);
  const star = { i, ...nm, cls: cl, label: info.label, temp, L, R, color: kelvinRGB(temp), seed: hashInt(GALAXY_SEED, i, 2),
                 pos: [galaxy.pos[i*3], galaxy.pos[i*3+1], galaxy.pos[i*3+2]], planets: [] };
  const hz = Math.sqrt(L);
  let n = 1 + Math.floor(r() * (cl === 'M' ? 6 : 9));
  let a = (.04 + r()*.25) * Math.max(.3, Math.sqrt(L) * .6);
  for (let k = 0; k < n; k++){
    star.planets.push(makePlanet(star, k, a, hz, mulberry32(hashInt(star.seed, k, 3))));
    a *= 1.45 + r()*.9;
  }
  // guarantee every system shows something lively: if nothing in the habitable band, nudge one planet into it
  if (!star.planets.some(p => p.type === 'terra' || p.type === 'ocean') && r() < .45){
    const k = star.planets.reduce((best, p, j) => Math.abs(Math.log(p.a/hz)) < Math.abs(Math.log(star.planets[best].a/hz)) ? j : best, 0);
    star.planets[k] = makePlanet(star, k, hz * (.9 + r()*.25), hz, mulberry32(hashInt(star.seed, k, 4)), true);
  }
  // about one system in five is a binary: a cooler, smaller companion close to the primary, the planets on wide
  // circumbinary orbits (own random stream, so the planets of every system stay as they were)
  { const rb = mulberry32(hashInt(star.seed, 7, 11));
    if (rb() < .2){
      const f2 = .45 + rb()*.45, t2 = Math.max(2500, temp * f2), R2 = R * (.3 + rb()*.45);
      const cls2 = CLASSES.find(c => t2 >= CLASS_INFO[c].t[0]) || 'M';
      const sepAU = star.planets[0].a * (.1 + rb()*.12), M = Math.max(.1, Math.pow(L, .28));
      star.companion = { temp: t2, R: R2, cls: cls2, label: CLASS_INFO[cls2].label, L: L * Math.pow(f2, 4) * (R2/R)**2, color: kelvinRGB(t2),
                         sepAU, periodD: 365.25 * Math.sqrt(sepAU**3 / M), phase: rb()*TAU, q: R2 / (R + R2) };
    } }
  layoutSystem(star);
  starCache.set(i, star);
  return star;
}

function makePlanet(star, k, a, hz, r, forceHab){
  const Teq = 278 * Math.pow(star.L, .25) / Math.sqrt(a);
  let type;
  if (forceHab) type = r() < .62 ? 'terra' : 'ocean';
  else if (Teq > 750) type = r() < .6 ? 'lava' : 'barren';
  else if (Teq > 400) type = pickW(r, [['barren',.45],['desert',.4],['lava',.15]]);
  else if (Teq > 245){ type = pickW(r, [['terra',.42],['ocean',.25],['desert',.33]]); if (Teq > 320 && type !== 'desert') type = 'desert'; } // liquid water only in the temperate band
  else if (Teq > 165) type = pickW(r, [['ice',.4],['terra',.15],['barren',.2],['desert',.1],['gas',.15]]);
  else type = pickW(r, [['gas',.58],['ice',.32],['barren',.1]]);
  const gas = type === 'gas';
  // wider mass/density range so players experience real low-g moons (~0.14g) and heavy super-Earths (~2.6g)
  const sizeRoll = r();
  const radiusKm = gas ? 24000 + r()*60000
                 : type === 'barren' ? (sizeRoll < .35 ? 1200 + r()*1600 : 2200 + r()*4800)
                 : sizeRoll < .16 ? 2100 + r()*1600
                 : sizeRoll > .84 ? 9000 + r()*4200
                 : 3600 + r()*5800;
  const density = gas ? .7 + r()*.9 : (sizeRoll > .84 ? 5.2 + r()*2.2 : 3.2 + r()*2.6);
  const gravity = clamp(density/5.5 * radiusKm/6371, gas ? .4 : .12, gas ? 3.2 : 2.8); // in g
  let tempC = Teq - 273 + (type === 'terra' ? 15 : type === 'ocean' ? 10 : type === 'lava' ? 250 : type === 'desert' ? 25 : 0) + gauss(r)*8;
  const name = `${star.name} ${ROMAN[k]}`;
  const p = { k, name, type, a, Teq, tempC, radiusKm, gravity, seed: hashInt(star.seed, k, 9),
    period: 365.25 * Math.sqrt(a*a*a / Math.max(.08, Math.pow(star.L, .55))),
    day: gas ? 8 + r()*14 : 10 + r()*60, tilt: (r() < .1 ? r()*1.4 : r()*.45) * (r() < .5 ? -1 : 1),
    moons: gas ? Math.floor(r()*30) : Math.floor(r()*r()*4), rings: gas ? r() < .42 : type === 'ice' && r() < .12,
    life: 0, phase: r()*TAU };
  // most temperate and ocean worlds that are neither frozen nor boiling carry complex life (2 = ecosystem, 3 = also a civilization): ≈ 10 % of all planets
  if (type === 'terra' || type === 'ocean'){ const x = r(); p.life = x < .14 ? 3 : x < .71 ? 2 : x < .88 ? 1 : 0;
    if (tempC < -35 || tempC > 65) p.life = Math.min(p.life, 1); }             // complex life needs liquid water at the surface
  else if (type === 'ice' || type === 'desert'){ p.life = r() < .12 ? 1 : 0; }
  p.vis = visualParams(p, r, star);
  p.desc = describe(p, r);
  p.atmo = atmoText(p, r);
  return p;
}

// shader-facing parameters (palette etc.)
function visualParams(p, r, star){
  const v = { type: TYPE_ID[p.type], seed: [r()*100, r()*100, r()*100], sea: .5, mount: .5, crater: 0, cloud: 0, city: 0,
              atm: [0,0,0], atmDen: 0, cloudCol: [1,1,1], col: [], ringCol: [0,0,0], warp: r() };
  const jitter = (c, j = .06) => c.map(x => clamp(x + (r() - .5)*j, 0, 1));
  // alien vegetation stays muted like real foliage (bright, saturated hues read as paint), with wide exoplanet variety
  const vh = r();
  const veg = vh < .22 ? jitter([.12,.25,.075], .08)                       // Earth-like olive/green (~22%)
            : vh < .40 ? hsl(.46 + r()*.12, .34 + r()*.14, .14 + r()*.05)  // teal / cyan kelp-forest
            : vh < .56 ? hsl(.06 + r()*.09, .42 + r()*.16, .16 + r()*.06)  // amber / copper / rust savanna
            : vh < .72 ? hsl(.78 + r()*.16, .32 + r()*.15, .14 + r()*.05)  // plum / violet / crimson alien flora
            : vh < .86 ? hsl(.60 + r()*.12, .30 + r()*.14, .15 + r()*.05)  // indigo / slate-blue foliage
            : hsl(r(), .26 + r()*.14, .18 + r()*.06);                      // wild muted exoplanet hue
  // exoplanet sea, beach, and sky variations so worlds don't all look like Earth
  const seaMode = r();
  const seaDeep = seaMode < .32 ? [.015,.05,.16] : seaMode < .58 ? [.01,.075,.11] : seaMode < .78 ? [.04,.025,.12] : [.06,.045,.035];
  const seaShallow = seaMode < .32 ? [.04,.2,.38] : seaMode < .58 ? [.03,.26,.31] : seaMode < .78 ? [.14,.1,.32] : [.18,.14,.09];
  const beachCol = r() < .35 ? [.76,.70,.52] : r() < .5 ? [.62,.58,.64] : [.58,.42,.34];
  const atmCol = r() < .32 ? [.20,.45,1.0] : r() < .5 ? [.24,.62,.78] : r() < .68 ? [.55,.35,1.0] : r() < .84 ? [.92,.58,.36] : [.35,.72,.58];
  switch (p.type){
    case 'terra':
      v.sea = .48 + r()*.1; v.mount = .5 + r()*.5; v.cloud = .45 + r()*.25; v.atm = jitter(atmCol, .1); v.atmDen = 1;
      v.col = [jitter(seaDeep, .03), jitter(seaShallow, .05), jitter(beachCol, .06), veg, jitter([.36,.31,.24], .12), [.94,.95,.98], jitter([.62,.52,.32], .14), veg.map(x=>x*.58)];
      v.city = p.life === 3 ? 1 : 0; break;
    case 'ocean':
      v.sea = .72 + r()*.1; v.mount = .4; v.cloud = .55 + r()*.25; v.atm = jitter(atmCol, .1); v.atmDen = 1.15;
      v.col = [jitter(seaDeep, .03), jitter(seaShallow, .05), jitter(beachCol, .06), veg, jitter([.35,.3,.25], .12), [.95,.96,1], jitter([.7,.62,.45], .14), veg.map(x=>x*.62)];
      v.city = p.life === 3 ? 1 : 0; break;
    case 'desert': {
      const base = r() < .5 ? [.82,.52,.30] : r() < .5 ? [.86,.72,.48] : [.7,.38,.28];
      v.sea = .0; v.mount = .6 + r()*.4; v.cloud = r()*.12; v.atm = [1.0,.62,.35]; v.atmDen = .55;
      v.col = [base.map(x=>x*.6), base.map(x=>x*.8), base, jitter(base.map(x=>x*1.08)), base.map(x=>x*.65), [.92,.86,.78], [.5,.28,.18], [.95,.8,.6]]; break; }
    case 'ice':
      v.sea = .38; v.mount = .5; v.cloud = .2 + r()*.2; v.atm = [.45,.7,1.0]; v.atmDen = .45;
      v.col = [[.25,.42,.6],[.45,.65,.8],[.78,.86,.94],[.86,.92,.98],[.6,.68,.78],[1,1,1],[.55,.75,.9],[.9,.95,1]]; break;
    case 'lava':
      v.sea = .42 + r()*.1; v.mount = .7; v.cloud = .25; v.atm = [1.0,.45,.15]; v.atmDen = .7; v.cloudCol = [.25,.2,.18];
      v.col = [[1.0,.32,.04],[1.0,.6,.12],[.09,.07,.07],[.14,.11,.1],[.2,.16,.14],[.3,.25,.22],[.05,.04,.04],[1,.85,.4]]; break;
    case 'barren': {
      const g = r() < .6 ? [.5,.48,.46] : [.55,.42,.34];
      v.sea = 0; v.mount = .35; v.crater = 1; v.atmDen = 0;
      v.col = [g.map(x=>x*.6), g.map(x=>x*.75), g, g.map(x=>x*1.1), g.map(x=>x*.85), g.map(x=>x*1.25), g.map(x=>x*.5), g.map(x=>x*1.3)]; break; }
    case 'gas': {
      const themes = [ [[.85,.72,.55],[.65,.42,.28],[.95,.9,.8],[.75,.5,.35]], [[.35,.55,.85],[.2,.35,.7],[.7,.85,.95],[.15,.25,.55]],
                       [[.92,.85,.6],[.8,.68,.42],[.98,.95,.82],[.7,.55,.35]], [[.75,.5,.7],[.5,.3,.55],[.95,.8,.9],[.35,.2,.4]],
                       [[.5,.75,.6],[.3,.5,.4],[.85,.95,.85],[.2,.35,.3]] ];
      const t = pick(r, themes).map(c => jitter(c, .08));
      v.col = [t[0], t[1], t[2], t[3], t[0].map(x=>x*.8), t[2], [.85,.35,.25], t[1].map(x=>x*.7)];
      v.atm = V.norm(t[0]).map(x => Math.max(.15, x)); v.atmDen = .8; v.mount = 0;
      v.ringCol = jitter([.8,.72,.6], .25); break; }
  }
  if (p.rings && p.type !== 'gas') v.ringCol = [.75,.8,.85];
  return v;
}

function describe(p, r){
  const v = p.vis, s = [];
  const veg = v.col[3] ? v.col[3] : [0,0,0];
  const sea = v.col[1] ? v.col[1] : [0,0,0];
  const vegName = veg[2] > veg[1]*1.08 && veg[0] > veg[1]*1.05 ? '보랏빛'
                : veg[0] > veg[1]*1.25 && veg[1] > veg[2]*1.25 ? '호박빛'
                : veg[0] > veg[1]*1.2 ? '붉은'
                : veg[1] > veg[0]*1.15 && veg[2] > veg[0]*1.15 ? '청록빛'
                : veg[2] > veg[1]*1.08 ? '푸른'
                : '초록';
  const seaTone = sea[1] > sea[2]*1.05 ? '청록빛 바다' : sea[0] > sea[1]*1.15 ? '황갈빛 바다' : sea[0] > sea[1] && sea[2] > sea[1] ? '보랏빛 바다' : '푸른 바다';
  switch (p.type){
    case 'terra': s.push(pick(r, [`대륙과 ${seaTone}가 어우러진 온화한 세계입니다.`,'넓은 대양 사이로 대륙이 흩어져 있는 행성입니다.',`산맥이 대륙을 가로지르며 ${seaTone}를 품은 행성입니다.`]));
      if (p.life >= 2) s.push(`대륙 곳곳에 ${vegName} 식생과 숲이 퍼져 있습니다.`); break;
    case 'ocean': s.push(pick(r, [`행성 전체가 깊은 ${seaTone}로 덮여 있고, 작은 섬들만 드문드문 솟아 있습니다.`,'끝없는 수평선의 물의 세계입니다.']));
      if (p.life >= 2) s.push(`섬 곳곳에 ${vegName} 식생이 자리 잡고 있습니다.`); break;
    case 'desert': s.push(pick(r, ['메마른 모래 바다와 깊은 협곡이 이어지는 행성입니다.','바람이 깎아낸 고원과 모래 언덕의 세계입니다.'])); break;
    case 'ice': s.push(pick(r, ['두꺼운 얼음이 지표를 덮고 있습니다. 얼음 아래에 바다가 있을지도 모릅니다.','빙하와 설원이 끝없이 펼쳐진 차가운 세계입니다.'])); break;
    case 'lava': s.push(pick(r, ['별에 너무 가까워 지표가 녹아 흐르고 있습니다.','갈라진 현무암 지각 사이로 용암이 빛나는 지옥 같은 세계입니다.'])); break;
    case 'barren': s.push(pick(r, ['대기가 거의 없어 수십억 년의 충돌구가 그대로 남아 있습니다.','바람 한 점 없는 고요한 암석 세계입니다.'])); break;
    case 'gas': s.push(pick(r, ['거대한 구름 띠가 행성을 감싸고 소용돌이칩니다.','단단한 지표 없이 짙은 대기만으로 이루어진 거인입니다.']));
      if (p.rings) s.push('얇고 넓은 고리를 두르고 있습니다.'); break;
  }
  if (p.life >= 2){
    if (p.type === 'terra' || p.type === 'ocean') s.push(pick(r, ['초원에는 무리 지어 이동하는 동물들이 있고, 낮은 하늘에는 새 떼가 날아다닙니다.','낮게 날면 초원을 가로지르는 동물 무리와 하늘을 선회하는 새 떼를 볼 수 있습니다.']));
    s.push('연안에서는 플랑크톤이 번성해 바다 빛이 바뀌고, 밤바다는 생물 발광으로 푸르게 빛납니다.');
  }
  if (p.life === 1) s.push(p.type === 'ice' ? '얼음 틈과 습지대에 외계 미생물 군락이 번식하고 있습니다.' : p.type === 'desert' ? '바위와 그늘진 계곡에 건조성 미생물 흔적이 보입니다.' : '습지와 연안에 알록달록한 미생물 매트와 군락이 퍼져 있습니다.');
  if (p.life === 3) s.push('낮에는 정착지와 유기적인 경작지 사이를 오가는 외계인들이 보이고, 밤에는 불빛이 도시를 밝힙니다.');
  return s.join(' ');
}
function atmoText(p, r){
  if (p.vis.atmDen === 0) return '거의 없음';
  const a = p.vis.atm || [0,0,1];
  const tint = a[0] > a[2]*1.25 ? ' (황색 연무)' : a[0] > a[1]*1.3 && a[2] > a[1]*1.2 ? ' (보라 산란)' : a[1] > a[2]*1.1 ? ' (청록 연무)' : '';
  return ({ terra:'질소 · 산소', ocean:'질소 · 산소 · 수증기', desert:'이산화탄소 · 질소 (희박)', ice:'질소 · 메탄 (희박)', lava:'이산화황 · 이산화탄소 (짙음)', gas:'수소 · 헬륨' }[p.type]) + tint;
}

// system-view geometry (visual, not to scale)
function layoutSystem(star){
  star.visR = clamp(.8 + Math.log10(star.R + 1)*1.6, .7, 2.4);
  let a = star.visR * 2.6 + 1.2;
  const c = star.companion;
  if (c){ c.visR = star.visR * clamp(Math.sqrt(c.R / star.R), .35, .8); c.visSep = (star.visR + c.visR) * 1.9; a += c.visSep; }
  for (const p of star.planets){
    p.visR = p.type === 'gas' ? .5 + (p.radiusKm - 24000)/60000*.4 : .14 + (p.radiusKm - 1500)/8000*.2;
    const span = p.visR * (p.rings ? 2.4 : 1.2);
    a += span + .9; p.visA = a; a += span + .6;
    p.visPeriod = 40 * Math.pow(p.visA / 6, 1.5); // seconds per orbit at 1×
  }
}
// the two stars of a binary circle their common centre of mass (the origin of the system view)
function starPositions(star, t){
  const c = star.companion; if (!c) return [[0,0,0], null];
  const th = c.phase + t * TAU / 9, d = [Math.cos(th)*c.visSep, 0, Math.sin(th)*c.visSep];
  return [V.scale(d, -c.q), V.scale(d, 1 - c.q)];
}
function planetPos(p, t){ const th = p.phase + t * TAU / p.visPeriod; return [Math.cos(th)*p.visA, 0, Math.sin(th)*p.visA]; }
