// node tools/survey.js — statistics of the generated universe, and handy test targets.
const fs = require('fs'), path = require('path');
const src = ['util.js', 'universe.js'].map(f => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8')).join('\n');
const U = new Function(src + '; return { buildGalaxy, getStar, STAR_COUNT, PLANET_TYPES, LIFE, CLASSES };')();
const t0 = Date.now(), G = U.buildGalaxy();
console.log(`galaxy: ${U.STAR_COUNT} stars in ${Date.now() - t0} ms`);
const N = +(process.argv[2] || 20000), types = {}, life = [0,0,0,0], cls = {}; let planets = 0, rings = 0;
const finds = { civ: [], rings: [], lava: [], ocean: [], ice: [], desert: [], barren: [], terra: [] };
for (let i = 0; i < N; i++){
  const s = U.getStar(i, G); cls[s.cls] = (cls[s.cls] || 0) + 1;
  for (const p of s.planets){
    planets++; types[p.type] = (types[p.type] || 0) + 1; life[p.life]++; if (p.rings) rings++;
    const f = p.life === 3 ? 'civ' : p.rings && p.type === 'gas' ? 'rings' : p.type;
    if (finds[f] && finds[f].length < 3) finds[f].push(`${i},${p.k}  ${p.name}`);
  }
}
const pct = (n, d) => (100*n/d).toFixed(1) + '%';
console.log(`sampled ${N} stars, ${planets} planets (${(planets/N).toFixed(2)} per star)`);
console.log('classes:', Object.entries(cls).map(([k, v]) => `${k} ${pct(v, N)}`).join('  '));
console.log('types:  ', Object.entries(types).map(([k, v]) => `${k} ${pct(v, planets)}`).join('  '));
console.log('life:   ', life.map((v, i) => `${U.LIFE[i]} ${pct(v, planets)}`).join('  '), ` rings ${pct(rings, planets)}`);
for (const [k, v] of Object.entries(finds)) console.log(k.padEnd(7), v.join(' | '));
// determinism: the same star must generate identically twice
const a = JSON.stringify(U.getStar(4242, G)); 
const again = new Function(src + '; return { buildGalaxy, getStar };')(); const G2 = again.buildGalaxy();
console.log('deterministic:', a === JSON.stringify(again.getStar(4242, G2)));
