"use strict";
// ───────────── GLSL ─────────────
// Loops use `N + uZero` bounds (uZero is never set, so it is 0): the bound is then not a compile-time constant,
// which stops ANGLE/D3D's HLSL compiler from unrolling and inlining everything (compile time drops several-fold).
const GLSL_HEAD = `#version 300 es
precision highp float; precision highp int;
`;

const GLSL_NOISE = `
uniform int uZero;
float hash13(vec3 p3){ p3 = fract(p3 * .1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec3 hash33(vec3 p3){ p3 = fract(p3 * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }
float vnoise(vec3 x){
  vec3 i = floor(x), f = fract(x); f = f*f*(3. - 2.*f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// gradient noise with analytic derivatives (Inigo Quilez): x = value in ~[-1,1], yzw = gradient
vec4 noised(vec3 x){
  vec3 i = floor(x), w = fract(x);
  vec3 u = w*w*w*(w*(w*6. - 15.) + 10.), du = 30.*w*w*(w*(w - 2.) + 1.);
  vec3 ga = hash33(i)*2. - 1.,                gb = hash33(i + vec3(1,0,0))*2. - 1.;
  vec3 gc = hash33(i + vec3(0,1,0))*2. - 1.,  gd = hash33(i + vec3(1,1,0))*2. - 1.;
  vec3 ge = hash33(i + vec3(0,0,1))*2. - 1.,  gf = hash33(i + vec3(1,0,1))*2. - 1.;
  vec3 gg = hash33(i + vec3(0,1,1))*2. - 1.,  gh = hash33(i + vec3(1,1,1))*2. - 1.;
  float va = dot(ga, w), vb = dot(gb, w - vec3(1,0,0)), vc = dot(gc, w - vec3(0,1,0)), vd = dot(gd, w - vec3(1,1,0));
  float ve = dot(ge, w - vec3(0,0,1)), vf = dot(gf, w - vec3(1,0,1)), vg = dot(gg, w - vec3(0,1,1)), vh = dot(gh, w - vec3(1,1,1));
  float k7 = -va + vb + vc - vd + ve - vf - vg + vh;
  return vec4(va + u.x*(vb - va) + u.y*(vc - va) + u.z*(ve - va) + u.x*u.y*(va - vb - vc + vd) + u.y*u.z*(va - vc - ve + vg) + u.z*u.x*(va - vb - ve + vf) + k7*u.x*u.y*u.z,
              ga + u.x*(gb - ga) + u.y*(gc - ga) + u.z*(ge - ga) + u.x*u.y*(ga - gb - gc + gd) + u.y*u.z*(ga - gc - ge + gg) + u.z*u.x*(ga - gb - ge + gf) + (-ga + gb + gc - gd + ge - gf - gg + gh)*u.x*u.y*u.z
              + du * (vec3(vb, vc, ve) - va + u.yzx*vec3(va - vb - vc + vd, va - vc - ve + vg, va - vb - ve + vf) + u.zxy*vec3(va - vb - ve + vf, va - vb - vc + vd, va - vc - ve + vg) + u.yzx*u.zxy*k7));
}
const mat3 ROT = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
float fbm(vec3 p, int oct){
  float a = .5, s = 0., n = 0.;
  for (int i = 0; i < 14 + uZero; i++){ if (i >= oct) break; s += a*vnoise(p); n += a; p = ROT*p*2.03 + vec3(1.7, 9.2, 3.1); a *= .5; }
  return s / n;
}
float ridged(vec3 p, int oct){
  float a = .5, s = 0., n = 0., w = 1.;
  for (int i = 0; i < 14 + uZero; i++){ if (i >= oct) break; float r = 1. - abs(vnoise(p)*2. - 1.); r *= r; s += a*r*w; n += a; w = clamp(r*1.6, 0., 1.); p = ROT*p*2.11 + vec3(4.3, 1.1, 7.9); a *= .5; }
  return s / n;
}
vec2 sphere(vec3 ro, vec3 rd, float r){ // (tNear, tFar); tFar < 0 means miss
  float b = dot(ro, rd), c = dot(ro, ro) - r*r, h = b*b - c;
  if (h < 0.) return vec2(-1.);
  h = sqrt(h); return vec2(-b - h, -b + h);
}
vec3 tonemap(vec3 c){ c = 1. - exp(-c); return pow(c, vec3(1./2.2)); }
vec3 filmic(vec3 c){ c *= .9; c = (c*(2.51*c + .03)) / (c*(2.43*c + .59) + .14); return pow(clamp(c, 0., 1.), vec3(1./2.2)); }   // ACES fit (Narkowicz)
`;

// background stars + the galaxy band (system and planet views)
const GLSL_SKY = `
uniform vec3 uBandN; uniform vec4 uBandC;   // galaxy band: plane normal; tint and width (per galaxy)
vec3 starColor(float h){ return mix(vec3(1., .75, .55), vec3(.7, .82, 1.), h); }
vec3 starfield(vec3 rd, float pix){
  vec3 c = vec3(0.);
  for (int l = 0; l < 3 + uZero; l++){
    float sc = 70. * pow(2.3, float(l));
    vec3 p = rd * sc, id = floor(p), f = fract(p) - .5, h = hash33(id + float(l)*31.7);
    float th = l == 0 ? .975 : l == 1 ? .988 : .994;
    float b = smoothstep(th, 1., h.x); b = b*b * (2.2 - float(l)*.6);
    float d = length(f - (h - .5)*.6);
    float w = max(.05, pix * sc * 1.1);
    c += starColor(h.y) * b * smoothstep(w, w*.2, d) * 1.5;
  }
  float band = dot(rd, uBandN);
  float g = exp(-band*band*18.*uBandC.w);
  float n = fbm(rd*5. + 3., 5), n2 = fbm(rd*13., 4);
  c += uBandC.rgb * (vec3(.12, .1, .14) * g * (.35 + n) * .3 + vec3(.25, .12, .2) * pow(g, 3.) * smoothstep(.55, .8, n2) * .35 * min(uBandC.w, 1.));
  c -= vec3(.02) * g * smoothstep(.5, .75, fbm(rd*9. + 7., 4)) * min(uBandC.w, 1.);
  return max(c, 0.);
}
`;

// ── planet model, shared by the system impostors, the planet view, the bake and the probe ──
// Terrain = base(n) + base.relief * detail(n, oct).
//   base:   continents, mountain ranges, ridges, craters, first erosion octaves — smooth enough to bake into a cubemap
//   detail: further octaves of the same derivative-damped ("eroded") gradient-noise fbm, evaluated live with distance LOD
const GLSL_PLANET = `
#ifdef PTYPE
const int uType = PTYPE;      // planet view: one program per planet type, so the GPU compiler only sees that type's code
#else
uniform int uType;
#endif
uniform vec3 uSeed; uniform float uSea, uMount, uCrater, uCloud, uCity, uAtmDen, uWarp, uTime; uniform float uLife;
uniform vec3 uCol[8]; uniform vec3 uAtm; uniform vec3 uCloudCol; uniform vec3 uRingCol; uniform float uRings;
const float HMAX = .034;
const float DETAIL_FROM = 6.;   // erosion octaves below this are baked, the rest are evaluated live (planet view)
float gFoot = 0.;            // pixel footprint on the surface (radians), set by the caller; used to fade sub-pixel detail
vec3 gSun = vec3(0., 1., 0.);    // planet view: sun direction for surface details (other programs leave the default)
float gFarm = 0.;               // fields and towns under this point (trees keep out of them)
vec3 gCamN = vec3(0.);          // planet view: the point below the camera (herds shy away from it)
float gCav = 0.;             // planet view: > 0 on ridges, < 0 in hollows (from the terrain around the point)
// the first octaves of an fbm whose octaves are damped by the accumulated slope (smooth slopes, rough flats: eroded look).
// d returns the accumulated gradient so the live octaves can continue the same damping.
float erosion(vec3 p, out vec3 d){
  float a = .5, s = 0.; d = vec3(0.);
  for (int i = 0; i < int(DETAIL_FROM) + uZero; i++){
    vec4 nz = noised(p);
    d += nz.yzw;
    s += a * nz.x / (1. + dot(d, d)*.5);
    p = ROT*p*2.03 + vec3(1.7, 9.2, 3.1); a *= .52;
  }
  return s;
}
float surfaceLevel(float h){ return (uType == 3 || uType == 4) ? max(h, uSea) : h; } // ice + lava seas are solid
bool hasWater(){ return uType == 0 || uType == 1; }
// clouds: domain-warped fbm. The warp is low-frequency, so callers sampling nearby points can share it.
vec3 cloudQ(vec3 n){ return n*2.6 + uSeed*1.3 + vec3(uTime*.004, 0., uTime*.002); }
// Rodrigues rotation of n about the unit axis a by angle w
vec3 rotAbout(vec3 n, vec3 a, float w){ float c = cos(w), s = sin(w); return n*c + cross(a, n)*s + a*dot(a, n)*(1. - c); }
// cyclones over the oceans of wet worlds: one per hemisphere in the subtropics, slowly drifting west and turning the
// way the planet's spin makes them (opposite ways north and south)
vec3 cycloneC(int k){ float fk = float(k), s = k == 0 ? 1. : -1.;
  return normalize(vec3(sin(uSeed.x*3.1 + fk*2.7 - uTime*.0006), s*(.3 + .25*fract(uSeed.y*1.7 + fk*.37)), cos(uSeed.x*3.1 + fk*2.7 - uTime*.0006))); }
#ifdef NO_CYC
bool cyclones(){ return false; }
#else
bool cyclones(){ return hasWater() && uCloud > .3; }
#endif
float gCycTh = 0.;     // cloud threshold change near a cyclone, computed once per warp (callers share the warp of nearby points)
vec3 cloudWarp0(vec3 n){                 // without the cyclones (the terrain's cloud shadows: one inlined copy less to compile)
  vec3 q = cloudQ(n), w = vec3(0.);
  gCycTh = 0.;
  for (int k = 0; k < 3 + uZero; k++) w[k] = fbm(q*1.3 + (k == 0 ? 0. : k == 1 ? 5.2 : 9.1), 3) - .5;
  return w;
}
vec3 cloudWarp(vec3 n){
  vec3 w = cloudWarp0(n);
  if (cyclones()) for (int k = 0; k < 2 + uZero; k++){
    vec3 c = cycloneC(k); float d = length(n - c);
    gCycTh += -.13*exp(-pow((d - .022)/.01, 2.)) + .05*exp(-d*d/.004) + .6*smoothstep(.012, .004, d + (vnoise(n*420.) - .5)*.007);   // dense eyewall round a ragged clear eye

    // the angle grows toward the centre: the cloud field winds into spiral arms
    vec3 nr = rotAbout(n, c, (k == 0 ? 1. : -1.) * 5.5 * exp(-d*d/.012));
    w += (nr - n) * (2.6 / 1.6);
  }
  return w;
}
float cloudDensityW(vec3 n, vec3 w, int oct){
  float d = fbm(cloudQ(n) + w*1.6, oct);
  float th = .7 - uCloud*.32 + abs(n.y)*.04, fw = clamp(gFoot*25., 0., .25);
  th += gCycTh;                                                          // the cyclones' eye and eyewall (set by cloudWarp)

  return smoothstep(th - fw*.6, th + .085 + fw, d);
}
float cloudDensity(vec3 n, int oct){ return uCloud <= 0. ? 0. : cloudDensityW(n, cloudWarp(n), oct); }
// octaves of a noise of cells lattice cells per radian that stay above two pixels at this footprint (at most mx)
int octAt(float cells, int mx){ return clamp(int(floor(log2(1. / max(2. * cells * gFoot, 1e-5)))) + 1, 1, mx); }
vec3 gasColor(vec3 n){
  // storms: one great oval (its own colour, the bands curling round it) and a few small white ovals in other bands.
  // Each storm turns the flow near it, so the band pattern below is read through the swirled direction.
  vec3 sc = normalize(vec3(sin(uSeed.y), -.25 - fract(uSeed.z)*.3, cos(uSeed.y)));
  vec3 e = n - sc; float d = length(e*vec3(1., 1.9, 1.));                      // oval: wider than tall
  vec3 ns = rotAbout(n, sc, 2.6*exp(-d*d/.012) + uTime*.03*exp(-d*d/.006));
  float wsm = 0.;
  for (int k = 0; k < 3 + uZero; k++){
    float fk = float(k);
    vec3 wc = normalize(vec3(sin(uSeed.x*1.7 + fk*2.1), .35 - fk*.33 + sin(uSeed.z + fk)*.06, cos(uSeed.x*1.7 + fk*2.1)));
    float dk = length((ns - wc)*vec3(1., 1.8, 1.));
    ns = rotAbout(ns, wc, 1.8*exp(-dk*dk/.0018));
    wsm = max(wsm, smoothstep(.05, .022, dk));
  }
  vec3 q = ns * vec3(2.2, 7., 2.2) + uSeed;
  float t = fbm(q*1.2 + vec3(uTime*.01, 0., 0.), octAt(8.4, 6));
  // zonal shear: fine turbulence stretched along the bands, drifting at different speeds by latitude
  float sw = fbm(vec3(ns.x*4., ns.y*46., ns.z*4.) + uSeed*2. + vec3(uTime*.02*sin(ns.y*9.), 0., 0.), octAt(46., 5));
  float band = ns.y*7. + t*1.5 + sin(ns.y*19. + uSeed.x)*.35 + (sw - .5)*.5;
  float b1 = sin(band*3.1)*.5 + .5, b2 = sin(band*6.7 + 1.3)*.5 + .5;
  vec3 c = mix(uCol[0], uCol[1], smoothstep(.15, .85, b1));
  c = mix(c, uCol[2], smoothstep(.25, .9, b2)*.6);
  c *= .8 + .32*smoothstep(.1, .9, b2) - .12*smoothstep(.6, 1., b1) + (sw - .5)*.18;   // dark belts, bright zones, streaks
  c = mix(c, uCol[3], smoothstep(.55, .85, fbm(q*2.7, octAt(19., 5)))*.6);
  // the great storm: a coloured oval with a spiral structure and a pale collar
  if (d < .2){                                        // (only near it: most of the disc skips these octaves)
    float spiral = fbm(rotAbout(n, sc, 5.*exp(-d*d/.008))*24. + uSeed, octAt(24., 4));
    c = mix(c, uCol[6] * (.8 + .4*spiral), smoothstep(.15, .07, d + (spiral - .5)*.05) * .85);
  }
  c = mix(c, uCol[1]*1.08, smoothstep(.2, .15, d) * smoothstep(.12, .16, d) * .35);
  c = mix(c, vec3(.92, .9, .86), wsm * .7);
  return c * .84;                                   // cloud decks are bright, but not white paper: keep the bands off the tone curve's shoulder
}
#ifdef NOISE_TEX
vec4 noiseT(vec3 p);                                 // defined with the baked-terrain block
#endif
// winding channels (rivers, lava channels, crevasses): stretches of the zero set of a warped noise.
// channelV returns the noise (1 when the channels are below pixel size here); chCover the anti-aliased coverage of a width.
float channelV(vec3 n, float freq, vec3 sd, out float aa){
  aa = gFoot*freq*1.3 + 1e-6;
  if (aa > .05) return 1.;
  vec3 rq = n*freq + sd;
#ifdef NOISE_TEX
  vec3 rw = noiseT(rq*.31).yzw * .13;               // planet view: one fetch of the noise texture's gradient instead of three value noises
#else
  vec3 rw = vec3(vnoise(rq*.31), vnoise(rq*.31 + 7.1), vnoise(rq*.31 + 3.3)) - .5;
#endif
  return vnoise(rq + rw*2.4) - .5;
}
float chCover(float v, float aa, float wdt){
  return wdt <= 0. ? 0. : clamp((wdt - abs(v))/aa + .5, 0., 1.) * min(1., 2.*wdt/aa) * smoothstep(.05, .02, aa);
}
// albedo of the solid surface. n = direction, h = height 0..1, N = shading normal.
// rough = canopy amount (used for micro-relief); shiny = specular amount
vec3 surfaceAlbedo(vec3 n, float h, vec3 N, out vec3 emis, out float shiny, out float rough){
  emis = vec3(0.); shiny = 0.; rough = 0.;
  if (uType == 6) return gasColor(n);
  float slope = clamp(1. - dot(N, n), 0., 1.);
  float lat = abs(n.y);
  float fC = smoothstep(.004, .0012, gFoot);                       // fades the finest colour noise before it aliases
  float nA = fbm(n*4.1 + uSeed + 3., 4), nB = fbm(n*23. + uSeed.zxy, 3), nC = mix(.5, vnoise(n*170. + uSeed), fC);
  // frozen (ice) and crusted (lava) seas: cracks at three scales, tens of km down to a few hundred m, each anti-aliased by
  // the footprint and dropped before it falls below a pixel. One shared loop: every inlined channelV costs D3D compile time.
  float crOpen = 0., crCore = 0., crWide = 0., crust = 0.;
  // lava worlds crack on land too: fissures in the lowlands, fading out up the slopes
  float crLand = uType == 4 && h > uSea + .001 ? smoothstep(uSea + .45, uSea + .01, h) : 1.;
  if (((uType == 3 && h <= uSea + .001) || uType == 4) && crLand > 0.){
    bool lv = uType == 4;
    if (lv) crust = h > uSea + .001 ? 1. : smoothstep(.4, .6, fbm(n*26. + uSeed + vec3(uTime*.01), 4));
    for (int i = 0; i < 3 + uZero; i++){
      float fi = float(i), aa;
      float v = channelV(n, (lv ? 70. : 90.) * pow(lv ? 6.1 : 5.8, fi), uSeed*((lv ? 1.7 : 1.9) + (lv ? 1.3 : 1.7)*fi), aa);
      if (v >= 1.) break;
      float w = (lv ? (i == 0 ? .014*(.5 + crust) : i == 1 ? .016 : .018*crust) : .01 + .003*fi) * (i == 0 ? crLand*crLand : crLand);
      float k = lv ? (i == 0 ? 1. : i == 1 ? .85 : .6) : 1. - .25*fi;
      crOpen = max(crOpen, chCover(v, aa, w)*k);
      if (i < 2){ crCore = max(crCore, chCover(v, aa, w*.35)*(i == 0 ? 1. : .7)); crWide = max(crWide, chCover(v, aa, .03)*k); }
    }
  }  if (uType == 0 || uType == 1){
    float t = (h - uSea) / max(.001, 1. - uSea);
    if (t < 0.) return mix(uCol[2]*.45, uCol[2]*.85, smoothstep(-.07, 0., t));        // sea floor
    float fD = smoothstep(.0006, .00015, gFoot);                                         // ≈ 100 m colour noise, faded before it aliases
    float nD = mix(.5, vnoise(n*1300. + uSeed.yzx), fD);
    float valley = clamp(-gCav*2.5, 0., 1.), ridge = clamp(gCav*2.5, 0., 1.);
#ifdef NOISE_TEX
    // fine colour noise down to the pixel (≈ 1.5 km and 500 m cells), two texture fetches, each faded in before it can alias
    float fF1 = smoothstep(1.2e-4, 5e-5, gFoot), fF2 = smoothstep(4e-5, 1.6e-5, gFoot);
    float nF = (fF1 > 0. ? noiseT(n*4200. + uSeed).x*fF1 : 0.) + (fF2 > 0. ? noiseT(n*13000. + uSeed.yzx).x*.7*fF2 : 0.);
#else
    float nF = 0.;
#endif
    float temp = 1.08 - lat*1.12 - max(t - .3, 0.)*1.15 + (nA - .5)*.4 - ridge*.04;       // 1 = hot, <0 = frozen (lapse rate above the lowlands)
    float moist = fbm(n*2.7 + uSeed + 11., 4) + smoothstep(.1, 0., t)*.15 - (nB - .5)*.18 + valley*.1 - ridge*.05;
    vec3 grass = uCol[3] * (.8 + .3*nB) * (.92 + .16*nD) * (1. + .14*nF);
    grass = mix(grass, grass * vec3(1.1, 1.03, .78), smoothstep(.5, .72, nC*.6 + nD*.4) * .55);   // sun-dried meadows
    vec3 forest = uCol[7] * (.72 + .3*nC) * (.86 + .28*nD) * (1. + .2*nF);
    vec3 dry = mix(uCol[3], uCol[6], .62) * (.9 + .2*nB), desert = uCol[6] * (.9 + .14*nB + .1*nD), tundra = mix(uCol[4]*.8, uCol[3], .3) * (.92 + .16*nD);
    float fE = smoothstep(.0025, .0006, gFoot), nE = mix(.5, vnoise(n*420. + uSeed.zxy*1.7), fE);   // groves, ≈ 2 km
    float wForest = smoothstep(.5, .565, moist + (nC - .5)*.12 + (nE - .5)*.22 + (nD - .5)*.08 + nF*.035 + valley*.08) * smoothstep(.12, .32, temp);   // forests end at a fairly crisp, ragged edge
    vec3 c = mix(dry, grass, smoothstep(.38, .52, moist + (nD - .5)*.05));
    c = mix(c, forest, wForest);
    c = mix(c, desert, smoothstep(.43, .31, moist) * smoothstep(.45, .72, temp));
    c = mix(c, tundra, smoothstep(.3, .1, temp));
    float strata = mix(.5, sin(h*420. + nB*7. + nD*2.)*.5 + .5, fC);                      // layered rock on cliffs
    vec3 rock = uCol[4] * (.68 + .34*nB) * (.84 + .3*strata) * (.85 + .2*nD) * (1. + .16*nF);
    rock = mix(rock, rock * vec3(1.08, .96, .86), smoothstep(.4, .7, nA) * .6);           // iron-stained rock in places
    float rockW = smoothstep(.06, .16, slope + (nC - .5)*.04 + (nD - .5)*.03 + ridge*.03);
    c = mix(c, rock, rockW);
    vec3 sand = mix(uCol[2], dry, .35) * (.9 + .15*nC);
    c = mix(sand, c, smoothstep(.0008, .006, t + slope*.5 + (nB - .5)*.004 + (nD - .5)*.002));   // beaches: a thin band at the waterline
    // rivers: stretches of the zero set of a warped noise in low, wet country, anti-aliased by the pixel footprint
    float aa, v = channelV(n, 260., uSeed.yxz*3., aa);
    if (v < 1.){
      float wdt = .016 * smoothstep(.32, .02, t) * smoothstep(.36, .5, moist) * smoothstep(.04, .2, temp) * (.55 + valley)
                * smoothstep(.42, .62, vnoise(n*37. + uSeed.zyx)) * (1. - rockW);
      float cover = chCover(v, aa, wdt);
      c = mix(c, mix(c, sand*.8, .5), chCover(v, aa, wdt*1.8) * .5);                      // banks
      // river water is dark (it is mostly what it reflects): greyed blue, the sky's sheen and the sun glint come from shiny
      c = mix(c, mix(uCol[1]*.42, uCol[0]*.55 + vec3(.035, .04, .045), smoothstep(0., .9, cover)), cover); shiny = max(shiny, cover * .6);
    }
    float snow = smoothstep(.03, -.07, temp + (nC - .5)*.05 + (nD - .5)*.03) * (1. - smoothstep(.12, .26, slope + (nD - .5)*.05));
    snow = max(snow, smoothstep(.93, .975, lat + nA*.04));
    c = mix(c, uCol[5] * (.96 + .06*nD), clamp(snow, 0., 1.));    rough = wForest * (1. - rockW) * (1. - snow);
    // civilisation by day: alien settlements ringed by small organic cultivation plots (no hard district seams or Earth checkerboards).
#ifndef NO_CIV
    gFarm = 0.;
    float town = 0.;
    if (uCity > 0. && h > uSea + .002 && h < uSea + .25){
      float civ = clamp(max(smoothstep(.58, .78, fbm(n*4. + uSeed + 4., 4)), smoothstep(.09, .005, h - uSea)*.35), 0., 1.) * smoothstep(.85, .6, lat) * (1. - rockW) * (1. - clamp(snow, 0., 1.));
      float fF = smoothstep(2.2e-4, 6e-5, gFoot);
      // smooth continuous tangent frame warped gently by noise — eliminates cube-boundary diagonal seams
      vec3 g1 = normalize(cross(n, abs(n.y) < .85 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))), g2 = cross(n, g1);
      vec2 gp = vec2(dot(n, g1), dot(n, g2));
      gp += (vec2(vnoise(n*19. + uSeed), vnoise(n*19. + uSeed.yzx + 4.1)) - .5) * .018;
      if (civ > 0. && fF > 0.){
        vec2 fq = gp*vec2(4600., 3200.);
        fq += (vec2(vnoise(n*380. + uSeed.zxy), vnoise(n*380. + uSeed.yxz + 2.3)) - .5) * .55;   // organic curved plots
        vec3 fh = hash33(vec3(floor(fq), floor(n.x*10. + n.z*7.)));
        vec2 fr = fract(fq);
        float edge = min(min(fr.x, 1. - fr.x), min(fr.y, 1. - fr.y)), epx = gFoot*4600.;
        // alien crop tones harmonized with the world's own flora & soil palette
        vec3 crop = fh.x < .3 ? mix(uCol[3]*1.15, uCol[6]*.8, .45)
                  : fh.x < .55 ? mix(uCol[3]*1.35, vec3(.22, .24, .2), .2)
                  : fh.x < .78 ? mix(uCol[4]*.75, uCol[7]*1.1, .5)
                  : mix(uCol[6]*.85, uCol[7]*1.25, .35);
        float farm = civ * smoothstep(.52, .74, vnoise(n*110. + uSeed)) * (1. - wForest*.85) * fF;
        c = mix(c, crop * (.84 + .28*fh.y), farm*.68); gFarm = smoothstep(.18, .55, farm / max(fF, .01));
        c = mix(c, uCol[7]*.72, farm * smoothstep(.05 + epx, .05 - epx, edge) * .6 * smoothstep(.3, .1, epx));   // hedgerows
      }
      town = clamp(civ * (smoothstep(.60, .92, vnoise(n*260.)) + smoothstep(.74, 1., vnoise(n*720.))*.6), 0., 1.);
      if (town > .01){
        float fU = smoothstep(2.8e-5, 8e-6, gFoot);
        vec3 urb = mix(uCol[4]*.78, vec3(.32, .33, .35), .45);
        if (fU > 0.){
          vec2 bq = gp*vec2(38000., 28000.), bf = fract(bq); vec3 bh = hash33(vec3(floor(bq), 3.7));
          float be = min(min(bf.x, 1. - bf.x), min(bf.y, 1. - bf.y)), bpx = gFoot*38000.;
          vec3 roof = mix(mix(uCol[4]*.95, vec3(.44, .44, .46), .4), mix(uCol[6]*.9, uCol[0]*1.8 + .15, .35), step(.58, bh.x)) * (.75 + .45*bh.y);
          roof = mix(roof, uCol[7]*1.2, step(.82, bh.z) * .85);                                  // alien courtyard gardens
          urb = mix(urb, mix(roof, uCol[4]*.4, smoothstep(.09 + bpx, .09 - bpx, be)), fU);
        }
        c = mix(c, urb, town * mix(.52, .88, fU)); gFarm = max(gFarm, smoothstep(.15, .5, town));
      }
      // walking aliens in settlements and along nearby paths (clearly legible when skimming low)
      float fA = smoothstep(7e-5, 2.2e-5, gFoot);
      if (fA > 0. && town > .02){
        vec3 qa = n*11000., cia = floor(qa), ha = hash33(cia + uSeed.yxz*2.3);
        if (ha.x < smoothstep(.02, .35, town) * .82){
          float pa = uTime*(.18 + .22*ha.y) + ha.z*6.283;
          vec3 ctra = cia + .5 + (ha.zxy - .5)*.32 + vec3(sin(pa), sin(pa*.8 + .9), cos(pa))*.12;
          vec3 awa = ctra - gCamN*11000.; awa -= n*dot(awa, n); float daa = length(awa);
          ctra += awa / (daa + 1e-4) * .22 * smoothstep(4., .5, daa) * fA;
          vec3 ea = qa - ctra; ea -= n*dot(ea, n);
          vec3 sd = gSun - n*dot(gSun, n);
          float pxa = gFoot*11000.;
          vec3 t1 = normalize(cross(n, abs(n.y) < .85 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))), t2 = cross(n, t1);
          float hda = vnoise(n*140. + uSeed)*12.57 + ha.y*3.14;
          vec3 fwa = cos(hda)*t1 + sin(hda)*t2, swa = cross(n, fwa);
          float pwa = pxa*.6;
          // tall mantled figure + distinct ovoid head/crest
          float ab = max(smoothstep(.046 + pwa, .046 - pwa, length(vec2(dot(ea, fwa)*.95, dot(ea, swa)*1.45))),
                         smoothstep(.028 + pwa, .028 - pwa, length(vec2(dot(ea, fwa) - .052, dot(ea, swa)))));
          float ash = smoothstep(.05 + pwa, .05 - pwa, length((ea + sd*.05)*vec3(1., 1., 1.25))) * (1. - ab);
          vec3 robe = mix(vec3(.88, .92, .98), mix(uCol[3]*2.2, vec3(.95, .62, .28), fract(ha.z*5.7)), .55);
          robe = mix(robe, vec3(.32, .92, .95), step(.65, ha.y) * .45);                          // subtle alien accent
          c = mix(c, c*.42, ash * fA * .8);
          c = mix(c, robe * (.8 + .35*clamp(dot(ea, sd)*14., -.4, 1.)), ab * fA);
        }
      }
    }
#endif
    // natural features on all terra/ocean worlds: boulders, rocky outcrops, and microbial mats on uLife == 1
    float fH = smoothstep(6.8e-5, 2.2e-5, gFoot), fT = smoothstep(8e-6, 2.5e-6, gFoot);
    vec3 sdir = gSun - n*dot(gSun, n); sdir /= length(sdir) + 1e-4;                     // sun direction along the ground
    float fR = smoothstep(4.2e-5, 1.3e-5, gFoot);
    if (fR > 0. && t > .003){
      vec3 qr = n*24000.;
      qr += (vec3(vnoise(qr*.18), vnoise(qr*.18 + 5.7), vnoise(qr*.18 + 2.9)) - .5) * .65;
      vec3 cir = floor(qr), hr = hash33(cir + uSeed.xyz*4.7);
      // rocks cluster organically in outcrops near ridges, dry plains, and slopes (not evenly sprinkled)
      float rpatch = smoothstep(.38, .64, vnoise(n*310. + uSeed.xyz*2.1));
      float rdens = (.04 + .28*rockW + .16*(1. - wForest)*smoothstep(.5, .2, moist)) * (.35 + 1.3*rpatch) * (1. - clamp(snow, 0., 1.)*.7);
      if (hr.x < rdens){
        vec3 er = qr - (cir + .5 + (hr.yzx - .5)*.32); er -= n*dot(er, n);
        float pxr = gFoot*24000., rr = .09 + .08*hr.y, elr = sqrt(max(dot(gSun, n), .05));
        float rcov = smoothstep(rr + pxr*.6, rr - pxr*.6, length(er * vec3(1., 1., 1.25)));
        float rsh = smoothstep(rr + pxr*.6, rr - pxr*.6, length((er + sdir*min(rr*(.5 + .8*(1. - elr)), .09)) * vec3(1., 1., 1.25))) * (1. - rcov);
        vec3 rcol = uCol[4] * (.72 + .45*hr.z) * (.75 + .55*clamp(dot(er, sdir)/rr, -1., 1.));
        c = mix(c, c*.36, rsh * fR * .85);
        c = mix(c, rcol, rcov * fR);
      }
      // microbial mats / stromatolite mounds on microbial worlds (vivid ringed colonies so they clearly read as living worlds)
      if (uLife > .5 && uLife < 1.5){
        float mdens = smoothstep(.22, .48, moist) * smoothstep(.38, .005, t) * (1. - rockW) * .68;
        vec3 qm = n*10500.;
        qm += (vec3(vnoise(qm*.17 + 1.3), vnoise(qm*.17 + 8.1), vnoise(qm*.17 + 3.7)) - .5) * .72;
        vec3 cim = floor(qm), hm = hash33(cim + uSeed.zxy*6.1);
        if (hm.x < mdens){
          vec3 em = qm - (cim + .5 + (hm.yzx - .5)*.3); em -= n*dot(em, n);
          float pxm = gFoot*10500., rm = .14 + .1*hm.y, dm = length(em);
          float ring = smoothstep(rm + pxm*.6, rm - pxm*.6, dm);
          float inner = smoothstep(rm*.62 + pxm*.6, rm*.62 - pxm*.6, dm);
          float core = smoothstep(rm*.3 + pxm*.6, rm*.3 - pxm*.6, dm);
          vec3 outerC = mix(vec3(.12, .68, .58), vec3(.78, .42, .14), smoothstep(.3, .7, hm.z));
          vec3 midC = mix(vec3(.88, .66, .2), vec3(.22, .92, .72), hm.y);
          vec3 mcol = mix(outerC, midC, inner);
          mcol = mix(mcol, vec3(.96, .88, .62), core * .65);
          c = mix(c, c*.36, smoothstep(rm + pxm*.6, rm - pxm*.6, length(em + sdir*.07)) * (1. - ring) * fR * .85);
          c = mix(c, mcol, ring * fR * .95);
        }
      }
    }
#ifndef NO_LIFE
    // trees at two scales: single trees close up, big trees and groves from higher flight (cross-faded by pixel footprint)
    float fG = smoothstep(4.5e-5, 1.4e-5, gFoot);
    for (int L = 0; L < 2; L++){
      float sc = L == 0 ? 60000. : 18000., fw = L == 0 ? fT : fG * (1. - fT);
      if (uLife < 1.5 || fw <= 0. || t <= .003) continue;
      float dens = mix(L == 0 ? .18 : .22, .94, wForest) * smoothstep(.24, .42, moist) * smoothstep(-.02, .18, temp) * (1. - rockW) * (1. - clamp(snow, 0., 1.)) * smoothstep(.65, .2, gFarm);
      vec3 q = n*sc;
      q += (vec3(vnoise(q*.16), vnoise(q*.16 + 7.1), vnoise(q*.16 + 3.3)) - .5) * .7;   // break up cell grid rows
      vec3 ci = floor(q), h3 = hash33(ci + uSeed.zxy*(3.1 + float(L)));
      if (h3.x < dens){
        vec3 e = q - (ci + .5 + (h3.yzx - .5)*.34); e -= n*dot(e, n);
        float fT = fw, px = gFoot*sc, rad = .14 + .09*h3.y, el = sqrt(max(dot(gSun, n), .05));
        float crown = smoothstep(rad + px*.6, rad - px*.6, length(e));
        float shad = smoothstep(rad + px*.6, rad - px*.6, length(e + sdir*min(rad*(.55 + .9*(1. - el)), .10))) * (1. - crown);
        float lit = clamp(dot(e, sdir)/rad, -1., 1.), rim = smoothstep(rad*.5, rad, length(e));
        vec3 fc = uCol[7] * (1.35 + .45*h3.z) * (.72 + .62*lit) * (1. - .3*rim*(1. - lit)) * (1. + .28*smoothstep(.45, .85, vnoise(q*7.)));
        // alien foliage variety: occasional flowering/accent crowns per tree
        fc *= mix(vec3(.78, 1.06, .72), vec3(1.18, .96, .78), fract(h3.z*7.3));
        if (fract(h3.y*13.7) > .84) fc = mix(fc, mix(uCol[3]*1.6, uCol[6]*1.15, .4), .55);
        c = mix(c, c*.28, shad*fT*.92);
        c = mix(c, fc, crown*fT);
      }
    }
    if (uLife > 1.5 && fH > 0.){
      // abundant grazing regions with lively herds across open grassland and plains
      float herd = smoothstep(.26, .48, vnoise(n*220. + uSeed.zyx + vec3(uTime*.003, 0., 0.))) * smoothstep(.38, .58, vnoise(n*900. + uSeed.xzy*2.)) * (1. - rockW) * (1. - clamp(snow, 0., 1.)) * (1. - .75*wForest) * smoothstep(.0, .02, t) * smoothstep(-.05, .2, temp);
      if (herd > 0.){
        vec3 q = n*9000., ci = floor(q), h3 = hash33(ci + uSeed);
        if (h3.x < herd){
          float ph = uTime*(.12 + .18*h3.y) + h3.z*6.283;                                // a slow walk you can see
          vec3 ctr = ci + .5 + (h3.zxy - .5)*.4 + vec3(sin(ph), sin(ph*.7 + 1.), cos(ph))*.14;
          // animals shy away from the spot below a low-flying camera, so a herd parts as you skim over it
          vec3 aw = ctr - gCamN*9000.; aw -= n*dot(aw, n); float da = length(aw);
          ctr += aw / (da + 1e-4) * .3 * smoothstep(5., .6, da) * fH;
          vec3 e = q - ctr; e -= n*dot(e, n);
          vec3 sd = gSun - n*dot(gSun, n);
          float px = gFoot*9000.;                                                          // pixel size in cell units
          // a body and a head, facing the herd's heading (each animal turned a little its own way)
          vec3 t1 = normalize(cross(n, abs(n.y) < .85 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))), t2 = cross(n, t1);
          float hd = vnoise(n*70. + uSeed.yzx)*12.57 + (h3.y - .5)*1.4;
          vec3 fw = cos(hd)*t1 + sin(hd)*t2, sw = cross(n, fw);
          float pw = px*.6;
          #define ANIMAL(v) max(smoothstep(.05 + pw, .05 - pw, length(vec2(dot(v, fw)*.8, dot(v, sw)*2.))), smoothstep(.022 + pw, .022 - pw, length(vec2(dot(v, fw) - .068, dot(v, sw)))))
          float body = ANIMAL(e);
          float shad = ANIMAL(e + sd*.05) * (1. - body);
          #undef ANIMAL
          c = mix(c, c*.45, shad * fH * .8);
          // high-contrast coats harmonized with the alien world (a herd mostly one kind)
          float kind = fract(vnoise(n*70. + uSeed.zxy*1.3)*3. + h3.y*.35);
          vec3 coat = kind < .4 ? vec3(.62, .50, .34) : kind < .72 ? vec3(.80, .76, .68) : kind < .88 ? vec3(.22, .14, .1) : mix(vec3(.75, .62, .45), uCol[6]*1.1, .45);
          c = mix(c, coat * (.76 + .24*h3.z) * (.75 + .5*clamp(dot(e, sd)*14., -.5, 1.)), body * fH);
        }
      }
    }
#endif
    return c;
  }
  if (uType == 2){
    float fD = smoothstep(.0006, .00015, gFoot), nD = mix(.5, vnoise(n*1300. + uSeed.yzx), fD);
    float fR = smoothstep(4.5e-5, 1.3e-5, gFoot);
    float strata = sin(h*90. + fbm(n*8. + uSeed, 3)*5.)*.5 + .5;
    float ripple = mix(.5, sin(dot(n, vec3(3200., 900., 2800.)) + nD*6.)*.5 + .5, smoothstep(9e-5, 2.5e-5, gFoot));
    vec3 c = mix(uCol[0], uCol[2], smoothstep(.15, .6, h));
    c = mix(c, uCol[3], strata*.3);
    c = mix(c, uCol[4] * (.8 + .3*strata), smoothstep(.05, .16, slope));
    c = mix(c, uCol[6], smoothstep(.62, .78, nA)*.35);
    c *= (.84 + nB*.28) * (.9 + .18*nD) * (.92 + .14*ripple);
    if (fR > 0.){
      vec3 sdir = gSun - n*dot(gSun, n); sdir /= length(sdir) + 1e-4;
      vec3 qr = n*15000.; qr += (vec3(vnoise(qr*.18), vnoise(qr*.18 + 5.7), vnoise(qr*.18 + 2.9)) - .5) * .7;
      vec3 cir = floor(qr), hr = hash33(cir + uSeed.yxz*3.9);
      float rp = smoothstep(.35, .65, vnoise(n*260. + uSeed));
      if (hr.x < .12 + .35*rp + .25*smoothstep(.04, .14, slope)){
        vec3 er = qr - (cir + .5 + (hr.yzx - .5)*.32); er -= n*dot(er, n);
        float pxr = gFoot*15000., rr = .1 + .09*hr.y, elr = sqrt(max(dot(gSun, n), .05));
        float rcov = smoothstep(rr + pxr*.6, rr - pxr*.6, length(er * vec3(1., 1., 1.2)));
        float rsh = smoothstep(rr + pxr*.6, rr - pxr*.6, length((er + sdir*min(rr*(.6 + .9*(1. - elr)), .11)) * vec3(1., 1., 1.2))) * (1. - rcov);
        c = mix(c, c*.34, rsh * fR * .9);
        c = mix(c, uCol[4] * (.62 + .55*hr.z) * (.75 + .55*clamp(dot(er, sdir)/rr, -1., 1.)), rcov * fR);
      }
      if (uLife > .5 && uLife < 1.5 && hr.y < .35 && smoothstep(.04, .15, slope) > .15){
        c = mix(c, vec3(.65, .36, .18), fR * .35 * smoothstep(.45, .75, nC));
      }
    }
    return c;
  }
  if (uType == 3){
    if (h <= uSea + .001){
      // frozen sea: large floes, fractures and refrozen leads (dark, glassy), pressure ridges beside them
      float crack = ridged(n*14. + uSeed, 4); shiny = .4;
      float fD = smoothstep(.0006, .00015, gFoot), nD = mix(.5, vnoise(n*1300. + uSeed.zxy), fD);
      vec3 c = mix(uCol[2], uCol[0], smoothstep(.75, .95, crack)) * (.93 + .1*nB) * (.94 + .12*nD);
      c = mix(c, uCol[5], smoothstep(.55, .75, nC) * .35);                               // wind-packed snow on the floes
      float lead = crOpen, ridge = max(crWide - crOpen, 0.);
      c = mix(c, uCol[5]*1.05, ridge*.6);                                                 // pressure ridges: rubble, bright
      c = mix(c, uCol[0]*.4, lead);  shiny = mix(shiny, .9, lead);
      return c;
    }
    float hol = clamp(-gCav*2.5, 0., 1.);
    vec3 c = mix(uCol[3], uCol[5], smoothstep(.4, .8, h));
    c = mix(c, uCol[0]*1.3, hol*.45);                                            // blue ice in the hollows
    c = mix(c, uCol[4], smoothstep(.06, .18, slope)*.7);
    float aa, v = channelV(n, 520., uSeed.zxy*2., aa);                          // crevasse fields
    if (v < 1.) c = mix(c, uCol[0]*.45, chCover(v, aa, .012 * smoothstep(.5, .7, vnoise(n*44. + uSeed)) * (.4 + slope*6.)));
    shiny = .18 * (1. - smoothstep(.06, .18, slope));
    float nD = mix(.5, vnoise(n*1300. + uSeed.yxz), smoothstep(.0006, .00015, gFoot));
    float fRI = smoothstep(8e-5, 2e-5, gFoot);
    if (fRI > 0.){
      vec3 sdir = gSun - n*dot(gSun, n); sdir /= length(sdir) + 1e-4;
      vec3 qi = n*13000.; qi += (vec3(vnoise(qi*.18), vnoise(qi*.18 + 4.3), vnoise(qi*.18 + 8.1)) - .5) * .7;
      vec3 cii = floor(qi), hi = hash33(cii + uSeed.zxy*3.7);
      if (hi.x < .24 + .2*smoothstep(.04, .14, slope)){
        vec3 ei = qi - (cii + .5 + (hi.yzx - .5)*.3); ei -= n*dot(ei, n);
        float pxi = gFoot*13000., ri = .09 + .08*hi.y;
        float icov = smoothstep(ri + pxi*.6, ri - pxi*.6, length(ei));
        float ish = smoothstep(ri + pxi*.6, ri - pxi*.6, length(ei + sdir*.09)) * (1. - icov);
        c = mix(c, c*.42, ish * fRI * .85);
        c = mix(c, mix(uCol[5]*1.15, vec3(.55, .78, .98), hi.z), icov * fRI * .9);
        shiny = max(shiny, icov * fRI * .65);
      }
      if (uLife > .5 && uLife < 1.5 && hi.y < .3){
        c = mix(c, vec3(.18, .68, .72), fRI * .4 * smoothstep(.42, .72, nC));
      }
    }
    // snow is near white: keep it under the tone curve's shoulder so the relief and its shading still read
    return c * (.9 + nB*.15) * (.92 + .14*nD) * .62;
  }
  if (uType == 4){
    float flow = fbm(n*6. + uSeed + vec3(0., uTime*.02, 0.), 5);
    if (h <= uSea + .001){
      // lava lake: drifting crust over glowing melt, the crust broken by the shared crack field
      float hot = pow(flow, 2.5);
      float fD = smoothstep(.0006, .00015, gFoot), nD = mix(.5, vnoise(n*1300. + uSeed.yzx), fD);
      vec3 melt = mix(uCol[0]*vec3(.9, .5, .5), uCol[1], hot*.8);
      float open = crOpen, core = crCore;
      float c = crust * (1. - open);                                        // crust cover after cracking
      float pulse = .85 + .3*sin(uTime*.9 + n.x*900. + n.z*700.);
      // cooling melt goes from dull red at the crack edges to orange-yellow in the core
      vec3 crack = mix(uCol[0]*vec3(.8, .45, .5), uCol[1]*1.15, core) * open * (.45 + .9*core) * pulse;
      emis = melt * (1. - crust) * (.12 + 1.2*hot) + crack * (.7 + hot);
      vec3 rock = mix(uCol[6], uCol[2], .35 + .5*nB) * (.8 + .4*nD);
      return mix(uCol[2]*.25, rock, c);
    }
    float crack = ridged(n*9. + uSeed*2., 5);
    vec3 c = mix(uCol[2], uCol[4], smoothstep(.3, .9, h));
    emis = uCol[0] * smoothstep(.82, .97, crack) * 2.5 * smoothstep(uSea + .15, uSea, h + .05);
    float aa, v = channelV(n, 300., uSeed.yzx*2.3, aa);                         // lava channels down the plains
    if (v < 1.){
      float wc = .016 * smoothstep(uSea + .3, uSea + .02, h) * smoothstep(.4, .6, vnoise(n*31. + uSeed.zxy));
      float cover = chCover(v, aa, wc), core = chCover(v, aa, wc*.35), hot = .5 + .5*sin(uTime*.7 + v*60.);
      emis += mix(uCol[0]*vec3(.8, .45, .5), uCol[1]*1.15, core) * cover * (.6 + .9*core) * (.8 + .4*hot);
      c = mix(c, uCol[2]*.3, cover);
    }
    float nD = mix(.5, vnoise(n*1300. + uSeed.zxy), smoothstep(.0006, .00015, gFoot));
    if (crOpen > 0.){                                                           // lowland fissures: glowing core, scorched rims
      emis += mix(uCol[0]*vec3(.8, .45, .5), uCol[1]*1.1, crCore) * crOpen * (.5 + .8*crCore) * (.85 + .3*sin(uTime*.8 + n.y*800.));
      c = mix(c, uCol[6], min(crWide*1.5, 1.) * .6);
    }
    return mix(c, vec3(dot(c, vec3(.33))), .35) * .55 * (.75 + nB*.5) * (.82 + .36*nD);   // cooled basalt: dark, nearly grey
  }
  vec3 c = mix(uCol[1], uCol[3], smoothstep(.2, .8, h));            // barren: fine regolith, micro-craters, and strewn boulders
  float fD = smoothstep(.0006, .00015, gFoot), nD = mix(.5, vnoise(n*1300. + uSeed.yzx), fD);
  float fG2 = smoothstep(8e-5, 2.2e-5, gFoot);
  float nE2 = mix(.5, vnoise(n*5200. + uSeed.zxy), fG2);
  c = mix(c, uCol[5], smoothstep(.55, .7, nA)*.25);
  c = mix(c, uCol[4], smoothstep(.06, .2, slope)*.5);
  c *= (.76 + nB*.38) * (.86 + .28*nD) * (.88 + .24*nE2);
  float fR = smoothstep(9.5e-5, 2.2e-5, gFoot);
  if (fR > 0.){
    vec3 sdir = gSun - n*dot(gSun, n); sdir /= length(sdir) + 1e-4;
    // small impact micro-craters so bare moons look genuinely pockmarked up close
    vec3 qc = n*4800.; qc += (vec3(vnoise(qc*.22), vnoise(qc*.22 + 3.1), vnoise(qc*.22 + 7.4)) - .5) * .6;
    vec3 cic = floor(qc), hc = hash33(cic + uSeed.xyz*2.9);
    if (hc.x < .42){
      vec3 ec = qc - (cic + .5 + (hc.yzx - .5)*.28); ec -= n*dot(ec, n);
      float pxc = gFoot*4800., rc = .1 + .12*hc.y, dc = length(ec);
      float rim = smoothstep(.06 + pxc*.6, 0., abs(dc - rc));
      float bowl = smoothstep(rc + pxc*.6, rc*.4, dc);
      float lit = clamp(dot(ec, sdir)/(rc + 1e-4), -1., 1.);
      c = mix(c, c * (.68 + .28*lit), bowl * fR * .85);
      c = mix(c, c * (1.18 + .25*lit), rim * fR * .65);
    }
    // strewn rocks & boulders with crisp Apollo-like shadows
    vec3 qr = n*10500.; qr += (vec3(vnoise(qr*.18), vnoise(qr*.18 + 5.7), vnoise(qr*.18 + 2.9)) - .5) * .72;
    vec3 cir = floor(qr), hr = hash33(cir + uSeed.zxy*5.3);
    if (hr.x < .32 + .28*smoothstep(.04, .14, slope)){
      vec3 er = qr - (cir + .5 + (hr.yzx - .5)*.32); er -= n*dot(er, n);
      float pxr = gFoot*10500., rr = .09 + .1*hr.y, elr = sqrt(max(dot(gSun, n), .05));
      float rcov = smoothstep(rr + pxr*.6, rr - pxr*.6, length(er * vec3(1., 1., 1.2)));
      float rsh = smoothstep(rr + pxr*.6, rr - pxr*.6, length((er + sdir*min(rr*(.7 + 1.2*(1. - elr)), .13)) * vec3(1., 1., 1.2))) * (1. - rcov);
      c = mix(c, c*.22, rsh * fR * .95);
      c = mix(c, uCol[4] * (.45 + .78*hr.z) * (.62 + .72*clamp(dot(er, sdir)/rr, -1., 1.)), rcov * fR);
    }
  }
  return c;
}
float cityLights(vec3 n, float h){
#ifdef NO_CIV
  return 0.;
#endif
  if (uCity <= 0. || h < uSea + .002 || h > uSea + .25) return 0.;
  float coast = smoothstep(.25, .01, h - uSea);
  float region = smoothstep(.5, .7, fbm(n*4. + uSeed + 4., 4));
  float dots = smoothstep(.62, .95, vnoise(n*260.)) + smoothstep(.75, 1., vnoise(n*720.))*.6;
  float roads = smoothstep(.93, 1., ridged(n*40. + uSeed, 3)) * .3;
  return (dots + roads) * max(region, coast*.7) * smoothstep(.85, .6, abs(n.y));
}
vec4 ringSample(float r, float fw){ // r in planet radii, fw = radial width of the pixel's footprint; premultiplied rgba
  if (uRings <= 0. || r < 1.35 || r > 2.45) return vec4(0.);
  float x = (r - 1.35) / 1.1;
  // ringlets fade to their mean where a pixel spans several of them (seen edge-on from the ground they would shimmer)
  float d = mix(vnoise(vec3(r*38., 1., 2.)), .5, smoothstep(.25, .7, fw*38.))*.6 + mix(vnoise(vec3(r*110., 3., 1.)), .5, smoothstep(.25, .7, fw*110.))*.4;
  float a = smoothstep(0., .06, x) * smoothstep(1., .9, x) * (.25 + .75*d);
  a *= 1. - smoothstep(.03, .0, abs(x - .62)) * .9;
  vec3 c = uRingCol * (.55 + .6*d);
  return vec4(c*a, a) * .9;
}
`;

// base terrain (procedural). Used by the bake pass and by the system-view impostors.
const GLSL_TERRAIN_BASE = `
float craters(vec3 p){
  vec3 i = floor(p), f = fract(p); float h = 0.;
  for (int k = 0; k < 27 + uZero; k++){
    vec3 g = vec3(float(k - (k/3)*3), float((k/3) - (k/9)*3), float(k/9)) - 1., o = hash33(i + g);
    if (o.z < .45) continue;
    float r = .22 + .25*o.x, c = length(g + o*.8 + .1 - f) / r;
    if (c < 1.) h += (c*c - 1.) * .9; else h += max(0., .35 * (1. - (c - 1.)*2.5));
  }
  return h;
}
vec2 terrainBase(vec3 n, out vec3 eg){       // (height 0..1, relief = amplitude of the live detail); eg = erosion gradient so far
  eg = vec3(0.);
  if (uType == 6) return vec2(0.);
  vec3 p = n*1.6 + uSeed;
  vec3 w = vec3(0.);
  for (int k = 0; k < 3 + uZero; k++) w[k] = fbm(p*.7 + (k == 0 ? 3.1 : k == 1 ? 7.7 : 1.3), 3) - .5;
  vec3 pw = p + w*(.9 + uWarp*.9);
  float c = (fbm(pw, 5) - .5)*2.1 + .5;
  float land = smoothstep(uSea - .01, uSea + .12, c);
  float range = smoothstep(.42, .72, fbm(pw*.8 + 13.1, 3));
  float mm = land * mix(.12, 1., range) * uMount;
  float relief = land*.15 + mm*.3;
  float hilly = smoothstep(.35, .68, fbm(pw*5.3 + 4.4, 3));          // rolling hill country vs. flat plains, mountains always rough
  relief *= mix(.22, 1., max(hilly, range*smoothstep(.1, .5, mm)));
  float e = erosion(p*3.1 + 7.3, eg);
  float r = ridged(pw*2.4 + 5.3, 4);
  float coast = smoothstep(0., .1, c - uSea);                     // land climbs off the shoreline instead of lying flat at sea level
  float h = uSea + (c - uSea)*.55 + relief*(e + .35) + r*.15*mm*range + coast*(.018 + .03*fbm(pw*3.3 + 2.2, 3));
  if (uCrater > 0.){
    for (int k = 0; k < 3 + uZero; k++){
      float sc = k == 0 ? 5. : k == 1 ? 13. : 31.; vec3 sd = k == 0 ? uSeed : k == 1 ? uSeed.yzx : uSeed.zxy;
      h += craters(n*sc + sd) * (k == 0 ? .07 : k == 1 ? .035 : .015);
    }
  }
  return vec2(clamp(h, 0., 1.), relief);
}
float terrainH(vec3 n){ vec3 eg; return clamp(terrainBase(n, eg).x, 0., 1.); }
`;

// ── galaxy: points (stars, nebulae) ──
const VS_POINTS = GLSL_HEAD + `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aCol; layout(location=2) in float aSize;
uniform mat4 uVP; uniform vec3 uCam; uniform float uPx, uScale, uMinSize, uFade;
out vec3 vCol; out float vAlpha;
void main(){
  gl_Position = uVP * vec4(aPos, 1.);
  float d = length(aPos - uCam);
  float s = aSize * uScale * uPx / d;
  vAlpha = clamp(s / uMinSize, 0., 1.) * mix(1., smoothstep(0., 6., d), uFade);
  gl_PointSize = clamp(s, uMinSize, 140.);
  vCol = aCol;
}`;
const FS_POINTS = GLSL_HEAD + `
in vec3 vCol; in float vAlpha; uniform float uSoft, uGain; out vec4 o;
void main(){
  vec2 q = gl_PointCoord*2. - 1.; float d = dot(q, q);
  if (d > 1.) discard;
  float a = mix(exp(-d*6.) + .15*exp(-d*1.5), exp(-d*2.2) * (1. - d), uSoft);
  o = vec4(vCol * a * vAlpha * uGain, 0.);
}`;
const FS_DUST = GLSL_HEAD + `
in vec3 vCol; in float vAlpha; out vec4 o;
void main(){ vec2 q = gl_PointCoord*2. - 1.; float d = dot(q, q); if (d > 1.) discard; o = vec4(vec3(.5*(1. - d)*vAlpha), 0.); }`;

const VS_FULL = GLSL_HEAD + `
out vec2 vUv;
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p*2. - 1., 0., 1.); }`;

const FS_GALAXY_BG = GLSL_HEAD + GLSL_NOISE + GLSL_SKY + `
in vec2 vUv; uniform mat4 uInvVP; uniform vec3 uCam; uniform vec2 uRes; out vec4 o;
// this galaxy's unresolved light: bulge (axis scales, colour, three gaussian widths and weights) and disc or ring glow
uniform vec3 uBulgeAx, uBulgeC, uBulgeK, uBulgeW; uniform vec4 uDisk;
// the neighbouring galaxies in the sky: direction, colour, (size, cos inclination, position angle), (kind, arms, pitch)
uniform vec3 uOGd[5], uOGc[5], uOGp[5], uOGq[5];
vec3 farGalaxy(vec3 rd, int i){
  vec3 dir = uOGd[i]; float cs = dot(rd, dir);
  if (cs < .95 || dot(uOGc[i], uOGc[i]) == 0.) return vec3(0.);
  vec3 e1 = normalize(cross(dir, abs(dir.y) < .9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))), e2 = cross(e1, dir);
  vec2 q = vec2(dot(rd, e1), dot(rd, e2)) / cs;
  float ca = cos(uOGp[i].z), sa = sin(uOGp[i].z);
  q = mat2(ca, -sa, sa, ca) * q; q.y /= uOGp[i].y; q /= uOGp[i].x;
  float rr = length(q), kind = uOGq[i].x;
  if (rr > 1.6) return vec3(0.);
  float core = exp(-rr*rr*90.), disk, a = atan(q.y, q.x);
  vec3 warm = uOGc[i] * vec3(1.15, .9, .65), cool = uOGc[i] * vec3(.75, .9, 1.25);
  vec3 col;
  if (kind < .5){                                            // spiral: logarithmic arms
    float s = .5 + .5*cos(uOGq[i].y*(a - log(max(rr, .02))/uOGq[i].z));
    s = pow(s, 2.2);
    disk = exp(-rr*3.6) * mix(.25, 1.6, s) * smoothstep(.04, .14, rr);
    float knots = smoothstep(.6, .9, vnoise(vec3(q*40., float(i)))) * s * exp(-rr*2.);
    col = warm * (core*2.2 + exp(-rr*rr*14.)*.5) + cool * disk * .55 + vec3(1., .45, .6) * uOGc[i] * knots * .5;
  } else if (kind < 1.5){                                    // elliptical: smooth de Vaucouleurs-like glow
    col = warm * (exp(-pow(rr, .5)*5.2)*1.6 + core*1.2);
  } else if (kind < 2.5){                                    // ring
    float ring = exp(-pow((rr - .62)*7., 2.)) * (.7 + .5*vnoise(vec3(a*3., rr*9., float(i))));
    col = warm * (core*2. + exp(-rr*rr*40.)*.3) + cool * ring * .9;
  } else {                                                   // irregular: lumpy, blue, knots of star formation
    float n = vnoise(vec3(q*5., float(i)*3.)) * .7 + vnoise(vec3(q*13., 7.)) * .3;
    col = cool * exp(-rr*2.6) * smoothstep(.3, .75, n) * 1.2 + vec3(1., .5, .65) * uOGc[i] * smoothstep(.72, .85, n) * exp(-rr*2.) * .7;
  }
  return col * smoothstep(1.6, 1.1, rr);
}
void main(){
  vec4 w = uInvVP * vec4(vUv*2. - 1., 1., 1.); vec3 rd = normalize(w.xyz/w.w - uCam);
  vec3 c = starfield(rd, 1./uRes.y) * .45;
  for (int i = 0; i < 5 + uZero; i++) c += farGalaxy(rd, i);
  float b = dot(-uCam, rd); vec3 cp = uCam + rd*max(b, 0.); float d = length(cp * uBulgeAx);
  // from deep inside the bulge the closest-approach model would light every direction at full strength: fade it there
  float inB = mix(.04, 1., smoothstep(.3, 3., length(uCam * uBulgeAx) / sqrt(uBulgeK.x)));
  c += inB * uBulgeC * (exp(-d*d/uBulgeK.x) * uBulgeW.x + exp(-d*d/uBulgeK.y) * uBulgeW.y) + uBulgeC * vec3(.8, .87, 1.18) * exp(-d*d/uBulgeK.z) * uBulgeW.z;
  float tp = -uCam.y / rd.y;
  if (tp > 0. && uDisk.x > 0.){ vec3 hp = uCam + rd*tp; float r = length(hp.xz);
    float g = uDisk.w > 0. ? exp(-pow((r - uDisk.w)/9., 2.)) * 1.6 + exp(-r/12.) * .4 : exp(-r/30.);
    c += uDisk.xyz * g * .05 * smoothstep(0., .3, abs(rd.y)); }
  o = vec4(c, 1.);
}`;

// ── system view ──
const FS_SYS_SKY = GLSL_HEAD + GLSL_NOISE + GLSL_SKY + `
in vec2 vUv; uniform mat4 uInvVP; uniform vec3 uCam; uniform vec2 uRes; out vec4 o;
void main(){ vec4 w = uInvVP * vec4(vUv*2. - 1., 1., 1.); vec3 rd = normalize(w.xyz/w.w - uCam); o = vec4(tonemap(starfield(rd, 1./uRes.y)), 1.); }`;

// a comet in the system view: the coma round the head and two tails, each the glow of a 3D segment seen along the ray
// (closest approach of ray and segment, gaussian across it, widening down the tail). Ion tail: straight, blue, away from
// the star. Dust tail: broader, yellowish, bent back along the orbit. Drawn additively before the bodies so they cover it.
const FS_COMET = GLSL_HEAD + GLSL_NOISE + `
in vec2 vUv; uniform mat4 uInvVP; uniform vec3 uCam, uHead, uIon, uDust; uniform float uComa, uAct, uPix, uTime; out vec4 o;
float seg(vec3 ro, vec3 rd, vec3 a, vec3 u, float w0, float w1, out float s, out float t){
  vec3 w = ro - a; float b = dot(rd, u), c = dot(u, u), d = dot(rd, w), e = dot(u, w);
  s = clamp((e - b*d) / max(c - b*b, 1e-9), 0., 1.); t = max(s*b - d, 0.);
  float dist = length(w + t*rd - s*u), wd = mix(w0, w1, s), wm = max(wd, t*uPix*1.2);
  return exp(-dist*dist/(wm*wm)) * wd/wm;
}
void main(){
  vec4 wp = uInvVP * vec4(vUv*2. - 1., 1., 1.); vec3 rd = normalize(wp.xyz/wp.w - uCam);
  float s, t, L = length(uIon);
  float ion = seg(uCam, rd, uHead, uIon, uComa*.25, uComa*.9, s, t);
  ion *= smoothstep(0., .04, s) * pow(1. - s, 1.6) * (.75 + .25*sin(s*40. - uTime*1.5 + vnoise(vec3(s*9., uTime*.2, 0.))*4.));   // streamers
  float ds, dt; float dust = seg(uCam, rd, uHead, uDust, uComa*.4, uComa*2.6, ds, dt) * smoothstep(0., .05, ds) * pow(1. - ds, 2.2);
  vec3 w = uCam - uHead; float tc = max(-dot(w, rd), 0.), dc = length(w + tc*rd), pc = max(uComa, tc*uPix*1.5);
  float coma = exp(-dc/(pc*.35)) * uComa/pc, nuc = exp(-dc*dc/(pc*pc*.02));
  vec3 c = (vec3(.45, .68, 1.)*ion*.9 + vec3(1., .88, .66)*dust*.5) * uAct + vec3(.72, 1., .84)*coma*(.6 + 1.6*uAct) + vec3(1.)*nuc*1.2;
  o = vec4(pow(1. - exp(-c), vec3(1./2.2)), 0.);
}`;

const VS_BILL = GLSL_HEAD + `
uniform mat4 uView, uProj, uInvView; uniform vec3 uCenter; uniform float uSize;
out vec3 vWorld;
void main(){
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2. - 1.;
  vec3 vp = (uView * vec4(uCenter, 1.)).xyz;
  float k = clamp(-vp.z / max(1e-3, -vp.z - uSize), 1., 4.);
  vp.xy += c * uSize * k;
  vWorld = (uInvView * vec4(vp, 1.)).xyz;
  gl_Position = uProj * vec4(vp, 1.);
}`;

const FS_SYS_PLANET = GLSL_HEAD + GLSL_NOISE + GLSL_PLANET + GLSL_TERRAIN_BASE + `
in vec3 vWorld; uniform vec3 uCam, uCenter, uStarPos, uStarCol; uniform float uR; uniform mat3 uRot;
out vec4 o;
void main(){
  vec3 rd = normalize(vWorld - uCam), ro = (uCam - uCenter) / uR;
  gFoot = .005;                       // the orbit footprint of the planet view, so both views share the same look
  vec3 rdl = transpose(uRot) * rd, rol = transpose(uRot) * ro;
  vec3 L = normalize(transpose(uRot) * (uStarPos - uCenter));
  vec2 ts = sphere(rol, rdl, 1.);
  vec4 acc = vec4(0.);
  float tSurf = ts.y > 0. ? ts.x : 1e9;
  if (ts.y > 0.){
    vec3 n = normalize(rol + rdl*ts.x);
    vec3 col, emis = vec3(0.); float shiny = 0., rough;
    float dl = dot(n, L), day = smoothstep(-.08, .25, dl), diff = max(dl, 0.);
    {
      vec3 e1 = normalize(cross(n, abs(n.y) < .9 ? vec3(0,1,0) : vec3(1,0,0))), e2 = cross(n, e1);
      float eps = .004, hs[3];
      for (int k = 0; k < 3 + uZero; k++){ vec3 q = k == 0 ? n : normalize(n + (k == 1 ? e1 : e2)*eps); hs[k] = terrainH(q); }
      float h = hs[0];
      vec3 N = uType == 6 ? n : normalize(n - (e1*(hs[1] - h) + e2*(hs[2] - h)) * HMAX / eps * 1.5);
      vec3 alb;
      if (hasWater() && h < uSea){ alb = mix(uCol[1], uCol[0], smoothstep(0., .12, uSea - h)); N = n; shiny = 1.; }
      else alb = surfaceAlbedo(n, surfaceLevel(h), N, emis, shiny, rough);
      float dN = max(dot(N, L), 0.);
      col = alb * (dN*.95 + .015) * day;
      if (shiny > 0.){ vec3 rf = reflect(rdl, N); col += uStarCol * pow(max(dot(rf, L), 0.), 60.) * shiny * .8 * day; }
      col += emis * (.35 + .65*(1. - day));
      col += vec3(1., .75, .4) * cityLights(n, h) * (1. - smoothstep(-.15, .1, dl)) * 1.4;
      float cd = uType == 6 ? 0. : cloudDensity(n, 5);
      col = mix(col, uCloudCol * (diff*.95 + .03), cd*.9);
    }
    float mu = clamp(dot(-rdl, n), 0., 1.);
    col += uAtm * pow(1. - mu, 3.) * uAtmDen * smoothstep(-.3, .4, dl) * .9;
    col *= uStarCol;
    acc = vec4(col, 1.);
  } else if (uAtmDen > 0.){
    float b = dot(rol, rdl); vec3 cp = rol - rdl*b; float d = length(cp);
    if (b < 0. && d < 1.08){ vec3 n = normalize(cp); float dl = dot(n, L);
      float a = smoothstep(1.08, 1., d) * uAtmDen * smoothstep(-.35, .3, dl) * .8; acc = vec4(uAtm*uStarCol*a, a*.6); }
  }
  if (uRings > 0. && abs(rdl.y) > 1e-4){
    float tr = -rol.y / rdl.y;
    if (tr > 0.){ vec3 pr = rol + rdl*tr; vec4 rc = ringSample(length(pr.xz), 0.);
      if (rc.a > 0.){
        vec2 sh = sphere(pr, L, 1.);
        rc.rgb *= (sh.y > 0. ? .08 : 1.) * uStarCol * (.35 + .65*abs(L.y) + .2);
        if (tr < tSurf) acc = rc + acc*(1. - rc.a); else acc = acc + rc*(1. - acc.a);
      } }
  }
  if (acc.a <= 0.003 && dot(acc.rgb, vec3(1.)) < .003) discard;
  acc.rgb = tonemap(acc.rgb / max(acc.a, 1e-3)) * acc.a;
  o = acc;
}`;

const FS_SYS_STAR = GLSL_HEAD + GLSL_NOISE + `
in vec3 vWorld; uniform vec3 uCam, uCenter, uStarCol; uniform float uR, uTime, uPix, uExpo, uSeed; out vec4 o;
// granulation: bright convection cells (Voronoi) parted by dark lanes, their centres slowly wandering, at the scales the
// pixel resolves; unresolved scales give their mean so nothing changes from far away
float gran(vec3 n, float f, float fp){
  float res = smoothstep(.6, .2, fp*f); if (res <= 0.) return .7;
  vec3 x = n*f, i = floor(x), fr = fract(x); float d1 = 8., d2 = 8., b1 = .5;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int k = -1; k <= 1; k++){
    vec3 g = vec3(k, y, z), h = hash33(i + g), r = g + .5 + .42*sin(uTime*.25 + 6.283*h) - fr; float d = dot(r, r);
    if (d < d1){ d2 = d1; d1 = d; b1 = h.z; } else if (d < d2) d2 = d; }
  d1 = sqrt(d1); d2 = sqrt(d2);
  float v = (.3 + .7*smoothstep(0., .2 + fp*f, d2 - d1)) * (1.15 - .55*d1) * (.75 + .5*b1);
  return mix(.7, v, res); }
void main(){
  vec3 rd = normalize(vWorld - uCam), ro = (uCam - uCenter)/uR;
  vec2 ts = sphere(ro, rd, 1.);
  float b = dot(ro, rd); float d = length(ro - rd*b);
  vec3 c;
  if (ts.y > 0.){
    vec3 n = normalize(ro + rd*ts.x); float mu = max(dot(n, -rd), 0.);
    float fp = ts.x * uPix / max(mu, .08);                                            // pixel footprint on the surface (radii)
    float g = fbm(n*9. + vec3(uTime*.05), 5), g2 = fbm(n*30. - vec3(uTime*.08), 4);
    // cells at three scales, each fading in only once it is resolved, so far away the disc looks as before
    float gr = 1. + .2*(gran(n, 90., fp) - .7) + .55*(gran(n, 420., fp) - .7) + .2*(gran(n, 1900., fp) - .7);
    // sunspots: dark umbra in a brown penumbra, in the low-latitude belts, with bright faculae around them near the limb
    vec3 q = n + vec3(uSeed, uSeed*1.7, uTime*.0004);
    float belt = smoothstep(.5, .25, abs(n.y)) * smoothstep(.04, .12, abs(n.y));
    float sp = vnoise(q*5.) * vnoise(q*13. + 7.) * (.85 + .3*vnoise(n*60.)) * belt;
    float pen = smoothstep(.5, .53, sp), umb = smoothstep(.6, .63, sp), fac = smoothstep(.3, .48, sp) * (1. - pen) * pow(1. - mu, 1.2);
    c = uStarCol * (1.6 + g*1.4 + g2*.6) * gr * (.45 + .55*pow(mu, .45));
    c *= mix(vec3(1., .42, .14), vec3(1.), smoothstep(.55, 1., gr)) * (1. + .6*max(gr - 1., 0.));   // lanes are cooler: redder, not just dimmer
    c += uStarCol * smoothstep(.62, .8, g) * 1.5;
    c *= mix(vec3(1., .5, .28), vec3(1.), pow(mu, .3));                                // the limb is cooler: redder as well as darker
    c *= mix(1., mix(.5, .1, umb), pen); c *= vec3(1., mix(1., .82, pen - umb), mix(1., .7, pen - umb));
    c += uStarCol * fac * 2.2;
  } else {
    float k = max(d - 1., 0.);
    float ang = atan(ro.y - rd.y*b, ro.x - rd.x*b);
    float rays = .6 + .4*fbm(vec3(ang*3., uTime*.1, k*2.), 3);
    c = uStarCol * (exp(-k*3.2)*1.6*rays + exp(-k*.8)*.3) * smoothstep(5.6, 2.2, d);
    // close in: the chromosphere's thin rim and prominences (arcs and plumes of glowing hydrogen) standing off the limb
    float fp = max(-b, 0.) * uPix, near = smoothstep(.02, .004, fp);
    if (near > 0. && k < .25){
      vec3 lp = (ro - rd*b) / d;                                                       // direction of the limb point
      float pr = vnoise(lp*5. + uSeed) * vnoise(lp*11. + uSeed + 3.), arc = fbm(vec3(lp*12.) + vec3(k*14., 0., uTime*.05), 3);
      float h = .02 + .12*smoothstep(.3, .55, pr);
      float prom = smoothstep(h, h*.2, k) * smoothstep(.4, .6, arc) * smoothstep(.28, .4, pr);
      float chrom = exp(-k/.006) * (.7 + .3*arc);
      c += (vec3(1., .3, .28) * (prom*3. + chrom*2.5)) * near;
    }
    c *= uExpo;
    o = vec4(1. - exp(-c), 0.); if (dot(o.rgb, vec3(1.)) < .002) discard; return;
  }
  // stopped down near the star, its own hue comes through (a deeper, saturated version of the star's colour)
  vec3 hue = pow(uStarCol, vec3(9.)); hue *= 1.6 / max(max(hue.r, hue.g), hue.b);
  c *= mix(hue, vec3(1.), smoothstep(.45, 1., uExpo));
  o = vec4(tonemap(c * 1.4 * uExpo), 1.);
}`;
const VS_LINE = GLSL_HEAD + `
layout(location=0) in vec3 aPos; uniform mat4 uVP; void main(){ gl_Position = uVP * vec4(aPos, 1.); }`;
const FS_LINE = GLSL_HEAD + `uniform vec4 uColor; out vec4 o; void main(){ o = uColor; }`;

// ── 3D noise texture generator: tileable gradient noise, period 8 cells, 8 texels per cell. rgba = (value, gradient) ──
const GLSL_NOISE_SCALE = `const float NOISE_INV = .125;          // 1 / noise period (cells); must match NOISE_PERIOD in gl.js
const vec4 NOISE_SCALE = vec4(1.2, 3.5, 3.5, 3.5);      // value and gradient range of the 8-bit noise texture
`;
const FS_NOISE = GLSL_HEAD + GLSL_NOISE_SCALE + `
uniform float uLayer; out vec4 o;
vec3 grad(ivec3 c){
  c &= 7;
  uint h = uint(c.x + c.y*8 + c.z*64) * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u; h = (h >> 22u) ^ h;
  return vec3(float(h & 1023u), float((h >> 10u) & 1023u), float((h >> 20u) & 1023u)) / 511.5 - 1.;
}
void main(){
  vec3 p = vec3(gl_FragCoord.xy, uLayer + .5) / 8.;
  ivec3 i = ivec3(floor(p)); vec3 w = fract(p);
  vec3 u = w*w*w*(w*(w*6. - 15.) + 10.), du = 30.*w*w*(w*(w - 2.) + 1.);
  vec3 ga = grad(i), gb = grad(i + ivec3(1,0,0)), gc = grad(i + ivec3(0,1,0)), gd = grad(i + ivec3(1,1,0));
  vec3 ge = grad(i + ivec3(0,0,1)), gf = grad(i + ivec3(1,0,1)), gg = grad(i + ivec3(0,1,1)), gh = grad(i + ivec3(1,1,1));
  float va = dot(ga, w), vb = dot(gb, w - vec3(1,0,0)), vc = dot(gc, w - vec3(0,1,0)), vd = dot(gd, w - vec3(1,1,0));
  float ve = dot(ge, w - vec3(0,0,1)), vf = dot(gf, w - vec3(1,0,1)), vg = dot(gg, w - vec3(0,1,1)), vh = dot(gh, w - vec3(1,1,1));
  float k7 = -va + vb + vc - vd + ve - vf - vg + vh;
  vec4 r = vec4(va + u.x*(vb - va) + u.y*(vc - va) + u.z*(ve - va) + u.x*u.y*(va - vb - vc + vd) + u.y*u.z*(va - vc - ve + vg) + u.z*u.x*(va - vb - ve + vf) + k7*u.x*u.y*u.z,
           ga + u.x*(gb - ga) + u.y*(gc - ga) + u.z*(ge - ga) + u.x*u.y*(ga - gb - gc + gd) + u.y*u.z*(ga - gc - ge + gg) + u.z*u.x*(ga - gb - ge + gf) + (-ga + gb + gc - gd + ge - gf - gg + gh)*u.x*u.y*u.z
           + du * (vec3(vb, vc, ve) - va + u.yzx*vec3(va - vb - vc + vd, va - vc - ve + vg, va - vb - ve + vf) + u.zxy*vec3(va - vb - ve + vf, va - vb - vc + vd, va - vc - ve + vg) + u.yzx*u.zxy*k7));
  o = clamp(r / NOISE_SCALE * .5 + .5, 0., 1.);       // 8-bit storage
}`;

// ── bake: base terrain into two cubemaps (one face per draw): A = (height, relief), B = erosion gradient so far ──
const FS_BAKE = GLSL_HEAD + GLSL_NOISE + GLSL_PLANET + GLSL_TERRAIN_BASE + `
uniform int uFace; uniform float uSize;
layout(location = 0) out vec4 oA; layout(location = 1) out vec4 oB;
void main(){
  vec2 st = gl_FragCoord.xy / uSize * 2. - 1.; float sc = st.x, tc = st.y;
  vec3 d = uFace == 0 ? vec3(1., -tc, -sc) : uFace == 1 ? vec3(-1., -tc, sc) : uFace == 2 ? vec3(sc, 1., tc)
         : uFace == 3 ? vec3(sc, -1., -tc) : uFace == 4 ? vec3(sc, -tc, 1.) : vec3(-sc, -tc, -1.);
  vec3 eg; vec2 b = terrainBase(normalize(d), eg);
  oA = vec4(b, 0., 1.); oB = vec4(eg, 1.);
}`;

// terrain lookup for the planet view and the probe: baked base + live detail octaves from the noise texture.
// The live octaves are evaluated around the camera (q = n - uCamN) with per-octave offsets computed in double precision on
// the CPU and wrapped to the noise period, so even the finest octave (≈ 10⁶ cycles per radian) keeps full float precision.
const GLSL_BAKED = `
uniform highp samplerCube uBaseA; uniform mediump samplerCube uBaseB; uniform mediump sampler3D uNoise;
` + GLSL_NOISE_SCALE + `
vec4 noiseT(vec3 p){ return (texture(uNoise, p * NOISE_INV) * 2. - 1.) * NOISE_SCALE; }
uniform vec3 uCamN; uniform mat3 uDetM; uniform vec3 uDetOff[12];
const float DENV = .045;                      // bound of |live detail|: far above it the march skips the detail entirely
const mat3 ROT2T = mat3(0.00, -1.624, -1.218, 1.624, .7308, -.9744, 1.218, -.9744, 1.2992);   // 2.03 · transpose(ROT)
// octave whose features are ≈ 3 pixels wide for a footprint (radians per pixel)
float octFoot(float foot){ return clamp(log2(.3 / (4.96*max(foot, 1e-9))) / 1.0215, 3., 17.); }
float dunes(vec3 n, float oct){ return (uType == 2 && oct > 7.) ? (sin(dot(n, vec3(1900., 240., 1160.)) + vnoise(n*140. + uSeed)*7.) * .5 + .5) * .0035 * smoothstep(7., 9., oct) : 0.; }
float detail(vec3 n, vec3 eg, float oct){
#ifdef NO_DETAIL
  return 0.;
#endif
  if (uType == 6 || oct <= DETAIL_FROM) return 0.;
  vec3 p = uDetM * (n - uCamN), d = eg; float a = .00987, s = 0.;          // .5 · .52^6
  for (int i = 0; i < 12 + uZero; i++){
    float fi = float(i) + DETAIL_FROM; if (fi >= oct) break;
    vec4 nz = noiseT(p + uDetOff[i]);
    d += nz.yzw;
    s += a * min(oct - fi, 1.) * nz.x / (1. + dot(d, d)*.5);
    p = ROT*p*2.03; a *= .52;
  }
  return s * 1.8;
}
// same, with the gradient with respect to the surface direction (analytic: one fetch per octave, no finite differences)
float detailG(vec3 n, vec3 eg, float oct, out vec3 g){
  g = vec3(0.);
  if (uType == 6 || oct <= DETAIL_FROM) return 0.;
  vec3 p = uDetM * (n - uCamN), d = eg; mat3 Mt = transpose(uDetM); float a = .00987, s = 0.;
  for (int i = 0; i < 12 + uZero; i++){
    float fi = float(i) + DETAIL_FROM; if (fi >= oct) break;
    vec4 nz = noiseT(p + uDetOff[i]);
    d += nz.yzw;
    float k = a * min(oct - fi, 1.) / (1. + dot(d, d)*.5);
    s += k * nz.x; g += k * (Mt * nz.yzw);
    p = ROT*p*2.03; Mt = Mt * ROT2T; a *= .52;
  }
  g *= 1.8; return s * 1.8;
}
float heightAt(vec3 n, float oct){
  vec2 b = texture(uBaseA, n).rg;
  return surfaceLevel(clamp(b.x + b.y*detail(n, texture(uBaseB, n).xyz, oct) + dunes(n, oct), 0., 1.));
}
`;

// Heightfield march. d is a vertical gap; a slope bound L turns it into a safe distance along the ray, which for
// grazing rays is several times the gap: d / (descent + L * horizontal). The minimum step is a fraction of a pixel.
// Two phases, so that neighbouring pixels (which run in lockstep on the GPU) do not all pay for the live detail
// whenever one of them needs it: A steps against the cheap upper bound of the terrain, B evaluates the detail.
// Returns 0 = escaped, 1 = hit, 2 = ran out of steps skimming the ground (callers treat it as ground).
// cone > 0 (coarse pass): stop as soon as the gap is too small to be sure that every ray of the cone (radius t·cone) is
// still above the ground; the full-resolution pass then starts from there.
const GLSL_MARCH = `
uniform float uPix;
int terrainMarch(vec3 ro, vec3 rd, inout float t, float tMax, float cone, out float tPrev){
  const float L = .75; tPrev = t;
  for (int pass = 0; pass < (cone > 0. ? 6 : 3) + uZero; pass++){
    for (int i = 0; i < 120 + uZero; i++){                              // A: upper bound only
      vec3 P = ro + rd*t; float r = length(P); vec3 n = P / r;
      vec2 b = texture(uBaseA, n).rg;
      float d = r - (1. + surfaceLevel(min(b.x + b.y*DENV, 1.))*HMAX);
      if (d < HMAX*.002 + t*.001) break;
      float c = dot(rd, n), k = max(max(-c, 0.) + L*sqrt(max(1. - c*c, 0.)), .2);
      tPrev = t; t += max(d / k * .9, t*uPix*.8);
      if (t > tMax) return 0;
    }
    for (int i = 0; i < 24 + uZero; i++){                               // B: live detail at a coarser LOD (the refine adds the rest)
      vec3 P = ro + rd*t; float r = length(P); vec3 n = P / r;
      vec2 b = texture(uBaseA, n).rg;
      if (r - (1. + surfaceLevel(min(b.x + b.y*DENV, 1.))*HMAX) > HMAX*.004 + t*.002) break;   // climbed out of the band
      float oc = octFoot(t*uPix) - 3.5;
      float d = r - (1. + surfaceLevel(clamp(b.x + b.y*detail(n, texture(uBaseB, n).xyz, oc) + dunes(n, oc), 0., 1.))*HMAX);
      if (cone > 0. && d < 1.5*(1. + L)*t*cone) return 1;
      if (d < max(t*uPix*.2, 1e-6)) return 1;
      float c = dot(rd, n), k = max(max(-c, 0.) + L*sqrt(max(1. - c*c, 0.)), .2);
      tPrev = t; t += max(d / k * .8, t*uPix*.8);
      if (t > tMax) return 0;
    }
  }
  // out of steps while skimming the top of the terrain band (grazing rays near the horizon): a ray that is still above the
  // ground and climbing away from it is sky. (Calling every such ray ground drew the horizon as a staircase of step counts.)
  vec3 P = ro + rd*t; float r = length(P); vec3 n = P / r;
  vec2 b = texture(uBaseA, n).rg;
  if (dot(rd, n) > 0. && r > 1. + surfaceLevel(clamp(b.x + b.y*detail(n, texture(uBaseB, n).xyz, octFoot(t*uPix) - 3.5), 0., 1.))*HMAX) return 0;
  return 2;
}
`;

// coarse pass: one ray per 4×4 block of the main pass, marched as a cone; writes how far every ray of the block can skip
// (or −1 where the whole block sees past the terrain). ≈ 1/16 of the march cost, and it removes most of the main march.
const FS_COARSE = GLSL_HEAD + '#define NOISE_TEX\n' + GLSL_NOISE + GLSL_PLANET + GLSL_BAKED + GLSL_MARCH + `
uniform vec3 uCam, uFwd, uRight, uUp; uniform vec2 uTan, uLow; uniform float uCone; out vec4 o;
void main(){
  vec2 ndc = gl_FragCoord.xy * 4. / uLow * 2. - 1.;
  vec3 ro = uCam, rd = normalize(uFwd + uRight*ndc.x*uTan.x + uUp*ndc.y*uTan.y);
  float res = -1.;
  vec2 tb = sphere(ro, rd, 1. + HMAX);
  if (uType != 6 && tb.y > 0.){
    float t = max(tb.x, 0.), tp;
    int st = terrainMarch(ro, rd, t, tb.y, uCone, tp);
    if (st != 0) res = t * .995;
  }
  o = vec4(res, 0., 0., 1.);
}`;

// ── planet view: full ray-march at a reduced, jittered resolution; writes colour + hit distance for the temporal resolve ──
const FS_PLANET = GLSL_HEAD + '#define NOISE_TEX\n' + GLSL_NOISE + GLSL_SKY + GLSL_PLANET + GLSL_BAKED + GLSL_MARCH + `
uniform vec3 uCam, uSun, uSunCol, uFwd, uRight, uUp; uniform vec2 uTan, uLow, uJit; uniform float uSunSize, uCone, uCoarseOn; uniform highp sampler2D uCoarse;
// moons: direction from the camera, (angular radius, planet-shadow amount, distance), albedo colour; uSkyR: sky to inertial
uniform vec3 uBodyD[4], uBodyA[4], uBodyC[4]; uniform mat3 uSkyR;
uniform vec3 uL2D, uL2C;      // a binary's companion star as a second light: direction, colour × brightness relative to the sun (0 = none)
uniform vec3 uMoonL, uMoonC;
uniform float uAurOn; uniform sampler2D uAur;         // aurora layer (see FS_AURORA)      // moonlight: direction and colour (night-adapted: bluish, far brighter than real moonlight)
uniform mat3 uMic13, uMic15; uniform vec3 uMicO13, uMicO15;      // octaves 13 and 15 of the detail domain (shading-only micro detail)
out vec4 o;      // rgb = colour; a = hit distance (> 0), or −(sky visibility) where the ray escapes
#if defined(PTYPE) && PTYPE == 6
const float ATMR = 1.022, ATMK = 2.4;   // gas giant: the visible haze is a thin skin on a huge planet; a crisp limb
#else
const float ATMR = 1.065, ATMK = 1.;
#endif
vec3 scatter(vec3 ro, vec3 rd, float tEnd, out vec3 trans){
  trans = vec3(1.);
  if (uAtmDen <= 0.) return vec3(0.);
  vec2 ta = sphere(ro, rd, ATMR); if (ta.y < 0.) return vec3(0.);
  float t0 = max(ta.x, 0.), t1 = min(ta.y, tEnd); if (t1 <= t0) return vec3(0.);
  // short paths (ground close below a low camera) vary slowly: fewer samples, and TAA averages their dithered positions
  int N = t1 - t0 < .04 ? 5 : t1 - t0 < .15 ? 8 : 12; float ds = (t1 - t0) / float(N); int NL = N + uZero, ML = (N < 12 ? 3 : 4) + uZero;
  // the terrain is drawn with exaggerated relief, so low flight sits geometrically high in the air: thin the air there,
  // which clears the aerial haze over the ground while long sky paths (optically thick either way) keep their colour
  float kA = tEnd > 1e3 ? 1. : mix(.3, 1., smoothstep(.02, .35, length(ro) - 1.));   // (rays into the open sky keep the full air: twilight glow)
  vec3 bR = uAtm * 24. * uAtmDen * kA * ATMK; vec3 bM = vec3(3.) * uAtmDen * kA * ATMK;
  // sunlight reaching the air crosses the whole atmosphere, thinned or not: the full density on the light path is what
  // turns low sunlight (and the sky lit by it) orange
  vec3 bRL = uAtm * 24. * uAtmDen * ATMK, bML = vec3(3.3) * uAtmDen * ATMK;
  // (its heights count from sea level: the exaggerated relief lifts the sea high into the air, where the light path would be too thin to redden)
  float R0 = 1. + (hasWater() ? uSea*HMAX : 0.);
  float odR = 0., odM = 0.; vec3 sR = vec3(0.), sM = vec3(0.);
  float jit = hash13(vec3(gl_FragCoord.xy, uJit.x*91.7));             // dithered sample positions: TAA averages the banding away
  for (int i = 0; i < NL; i++){
    vec3 p = ro + rd*(t0 + ds*(float(i) + jit));
    float hh = max(length(p) - 1., 0.) / (ATMR - 1.);
    float dR = exp(-hh*6.)*ds, dM = exp(-hh*16.)*ds; odR += dR; odM += dM;
    vec2 tl = sphere(p, uSun, ATMR); float dsl = tl.y / float(ML - uZero); float lR = 0., lM = 0.;
    for (int j = 0; j < ML; j++){ vec3 q = p + uSun*dsl*(float(j) + .5); float hl = max(length(q) - R0, 0.)/(ATMR - R0); lR += exp(-hl*6.)*dsl; lM += exp(-hl*16.)*dsl; }
    { float am = mix(1., 2.8, pow(1. - clamp(dot(p, uSun) / length(p), 0., 1.), 6.)); lR *= am; lM *= am; }   // Earth-like air mass (see sunTint)
    vec2 tp = sphere(p, uSun, .995); float sh = tp.x > 0. ? 0. : 1.;
    vec3 att = exp(-(bR*odR + bM*1.1*odM + bRL*lR + bML*lM)) * sh;
    sR += att*dR; sM += att*dM;
  }
  trans = exp(-(bR*odR + bM*1.1*odM));
  float mu = dot(rd, uSun), g = .78;
  float pR = .0597 * (1. + mu*mu);
  float pM = .1194 * ((1. - g*g)*(1. + mu*mu)) / ((2. + g*g) * pow(1. + g*g - 2.*g*mu, 1.5));
  return uSunCol * (sR*bR*pR + sM*bM*pM) * 22.;
}
// colour of the sunlight arriving at p after its path through the air, relative to the sun overhead there (so noon
// keeps its tuned look and low sun turns gold, then red)
vec3 sunTint(vec3 p){
  if (uAtmDen <= 0.) return vec3(1.);
  // air mass toward the sun without marching (a loop here, inlined at every use, multiplied the compile time): 1 overhead,
  // sqrt(πr/2H) at the horizon (Chapman), growing on past it until the day term takes the light away
  float r = length(p), mu = dot(p, uSun) / r, R0 = 1. + (hasWater() ? uSea*HMAX : 0.), H = ATMR - R0, hp = max(r - R0, 0.) / H;      // heights from sea level, as in scatter()
  vec2 Hs = vec2(H / 6., H / 16.), mh = sqrt(1.5708 * r / Hs);
  vec2 m = mu > 0. ? 1. / (mu * (1. - 1./mh) + 1./mh) : mh * exp(min(-mu * sqrt(r / Hs) * 1.2, vec2(3.)));
  // a small planet's horizon air mass (~14) is far below Earth's (~38): scale it up toward the horizon so low sun reddens like ours
  vec2 col = vec2(exp(-hp*6.), exp(-hp*16.)) * Hs * (m - 1.) * mix(1., 2.8, pow(1. - clamp(mu, 0., 1.), 6.));
  return exp(-(uAtm * 24. * col.x + 3.3 * col.y) * uAtmDen * ATMK);
}
float shadowRay(vec3 p, vec3 L){
  float res = 1., t = .0006;
  for (int i = 0; i < 12 + uZero; i++){
    vec3 q = p + L*t; float r = length(q);
    if (r > 1. + HMAX) break;
    float d = r - (1. + heightAt(q/r, min(octFoot(t*uPix), 7.))*HMAX);
    res = min(res, 10.*d/t); if (res < .01) break;
    t += max(d*.9, .0016 + t*.15);
  }
  return clamp(res, 0., 1.);
}
// shading normal: base gradient from the cubemap (central differences one texel apart, smooth under bilinear filtering)
// plus the analytic gradient of the live detail. Also returns a cavity term from the baked heights around the point.
vec3 surfNormal(vec3 n, float oct, out float hC, out float hRaw, out float det, out float cav){
  vec3 e1 = normalize(cross(n, abs(n.y) < .9 ? vec3(0,1,0) : vec3(1,0,0))), e2 = cross(n, e1);
  const float EB = .0028, EF = .011;
  vec2 b0 = texture(uBaseA, n).rg; vec3 eg = texture(uBaseB, n).xyz;
  float hx0 = texture(uBaseA, n + e1*EB).r, hx1 = texture(uBaseA, n - e1*EB).r, hy0 = texture(uBaseA, n + e2*EB).r, hy1 = texture(uBaseA, n - e2*EB).r;
  float far = texture(uBaseA, n + (e1 + e2)*EF).r + texture(uBaseA, n + (e1 - e2)*EF).r + texture(uBaseA, n - (e1 + e2)*EF).r + texture(uBaseA, n - (e1 - e2)*EF).r;
  vec3 gd; det = detailG(n, eg, oct, gd);
  float du = dunes(n, oct);
  vec2 g = vec2(hx0 - hx1, hy0 - hy1) / (2.*EB) + b0.y * vec2(dot(gd, e1), dot(gd, e2));
  if (du > 0.) g += cos(dot(n, vec3(1900., 240., 1160.))) * .00175 * vec2(dot(vec3(1900., 240., 1160.), e1), dot(vec3(1900., 240., 1160.), e2)) * smoothstep(7., 9., oct);
  hRaw = clamp(b0.x + b0.y*det + du, 0., 1.);
  hC = surfaceLevel(hRaw);
  cav = (b0.x - (hx0 + hx1 + hy0 + hy1)*.25) * 9. + (b0.x - far*.25) * 3.5 + b0.y*det*14.;   // > 0 on ridges, < 0 in hollows
  if ((uType == 3 || uType == 4) && hRaw <= uSea){ g = vec2(0.); cav = 0.; }
  return normalize(n - (e1*g.x + e2*g.y) * HMAX);
}
void main(){
  vec2 ndc = (gl_FragCoord.xy + uJit) / uLow * 2. - 1.;
  vec3 ro = uCam, rd = normalize(uFwd + uRight*ndc.x*uTan.x + uUp*ndc.y*uTan.y);
  vec3 col = vec3(0.); float vis = 1.;
  float sunD = acos(clamp(dot(rd, uSun), -1., 1.));
  // the sun's disc and glare, seen through the air between it and the camera (the view path is thinned for low flight)
  { vec3 st = sunTint(ro); col += uSunCol * (smoothstep(uSunSize, uSunSize*.8, sunD) * 40. * st*st + exp(-sunD/uSunSize*.35) * .25 * st); }   // the disc is far brighter than its glare: deepen its colour so it does not clip to white
  float tEnd = 1e4; bool solid = false; vec3 P = ro, n = vec3(0., 1., 0.); float h = 0., hRaw = 0., det = 0., cav = 0.;
  float camR = length(ro);
  if (uType != 6){
    vec2 tb = sphere(ro, rd, 1. + HMAX);
    if (tb.y > 0.){
      float t = max(tb.x, 0.), tPrev = t; bool out_ = false;
      if (uCoarseOn > 0.){                      // the coarse pass already marched a cone around this pixel's block
        float tc = texelFetch(uCoarse, ivec2(gl_FragCoord.xy) / 4, 0).r;
        if (tc < 0.) out_ = true; else t = max(t, tc);
      }
      if (!out_){
        float t0 = t;
        int st = terrainMarch(ro, rd, t, tb.y, 0., tPrev);
        if (st == 0) out_ = true; else solid = true;
        if (st == 2) tPrev = t;
        else if (st == 1 && tPrev >= t0 && t0 > max(tb.x, 0.)) tPrev = max(max(tb.x, 0.), t0 - t0*uCone*6.);   // hit on the first step past the coarse start: let the bisection reach back
      }
      if (!solid && !out_) { solid = true; tPrev = t; }               // ran out of steps skimming the ground: ground, not sky
      if (solid){                                                    // refine the crossing at full detail
        float a = tPrev, b = t;
#ifndef NO_REFINE
        for (int k = 0; k < 4 + uZero; k++){ float m = (a + b)*.5; vec3 q = ro + rd*m; float r = length(q); if (r < 1. + heightAt(q/r, octFoot(m*uPix) - .5)*HMAX) b = m; else a = m; }
#endif
        tEnd = b; P = ro + rd*tEnd; n = normalize(P);
      }
    }
  } else {
    vec2 tg = sphere(ro, rd, 1.);
    if (tg.y > 0. && tg.x > 0.){ solid = true; tEnd = tg.x; P = ro + rd*tEnd; n = normalize(P); }
  }
  vec3 N = n; float rough = 0.;
  float cosv = max(dot(-rd, n), .07), tEff = tEnd / cosv;             // distance stretched by the viewing angle
  gFoot = tEff * uPix;
#ifdef NO_NDETAIL
  if (solid && uType != 6) N = surfNormal(n, 6., h, hRaw, det, cav);
#else
  if (solid && uType != 6) N = surfNormal(n, octFoot(gFoot), h, hRaw, det, cav);
#endif
  // water
  float tW = 1e4;
  if (hasWater()){ vec2 tw = sphere(ro, rd, 1. + uSea*HMAX); if (tw.y > 0.) tW = tw.x > 0. ? tw.x : 1e4; }
  bool water = tW < tEnd;
  if (water || solid) vis = 0.;
  if (water){
    vec3 Pw = ro + rd*tW, nw = normalize(Pw);
    float depth = solid ? max(uSea - hRaw, 0.) : .05;                // vertical depth in height units
    float wf = tW * uPix / max(abs(dot(rd, nw)), .05);               // footprint on the water
    vec4 w1 = noised(nw*1400. + vec3(uTime*.35, 0., uTime*.2)), w2 = noised(nw*5200. - vec3(0., uTime*.6, uTime*.5)), w3 = noised(nw*21000. + vec3(uTime*1.1, uTime*.7, 0.));
    // swell (w1) only far out: close up its slopes read as huge mottled patches of reflected sky; nearer, the shorter waves take over
    vec3 g = w1.yzw*.6*smoothstep(4e-4, 1e-4, wf)*mix(.2, 1., smoothstep(.0008, .015, tW)) + w2.yzw*.4*smoothstep(1e-4, 2.5e-5, wf) + w3.yzw*.3*smoothstep(2.5e-5, 6e-6, wf); g -= nw*dot(g, nw);
    vec3 Nw = normalize(nw + g * mix(.07, .045, smoothstep(.02, .002, tW)));
    float dl = dot(nw, uSun), day = smoothstep(-.1, .2, dl);
    float fres = .02 + .98*pow(1. - max(dot(-rd, Nw), 0.), 5.);
    float dd = 1. - exp(-depth * 60.);
    vec3 body = mix(uCol[1]*1.1, uCol[0], dd) * (max(dl, 0.)*.85 + .03) * day;
    // living seas: plankton blooms swirl in green-turquoise filaments (seen from orbit) and glow blue on the night side
    float bloom = 0.;
#ifndef NO_LIFE
    if (uLife > 1.5){
      vec3 bq = nw*7. + uSeed.yzx + vec3(uTime*.002, 0., -uTime*.0015);
      bloom = smoothstep(.56, .78, fbm(bq + (vec3(fbm(bq*1.7, 3), fbm(bq*1.7 + 4.1, 3), 0.) - .5)*1.4, 4)) * (1. - abs(nw.y)*.6);
      body = mix(body, vec3(.06, .32, .26) * (max(dl, 0.)*.85 + .03) * day, bloom * .55);
    }
#endif
    if (solid && dd < .85) body = mix(uCol[2] * max(dot(N, uSun), 0.) * mix(vec3(1.), uCol[1]*2.2, .55), body, smoothstep(0., .85, dd));
    vec3 sky = mix(uAtm*.55, vec3(.75, .8, .9)*uAtmDen*.6, pow(1. - abs(dot(reflect(rd, Nw), nw)), 3.)) * day + .01;
    vec3 rf = reflect(rd, Nw);
    float gls = mix(500., 60., smoothstep(2e-5, 3e-4, wf));                      // glints widen where the waves are unresolved
    // energy-conserving lobe: the wide glint of unresolved waves (seen from orbit) is dimmer, not a white disc
    float spec = pow(max(dot(rf, uSun), 0.), gls) * (gls + 8.) * mix(.01, .07, smoothstep(3e-4, 2e-5, wf)) + pow(max(dot(rf, uSun), 0.), 30.) * .12;
    vec3 sTw = sunTint(Pw);
    col = mix(body * sTw, sky * mix(vec3(1.), sTw, .5), fres) + uSunCol * sTw * spec * day * smoothstep(-.02, .05, dl);
    col += uMoonC * pow(max(dot(rf, uMoonL), 0.), gls*1.6) * (gls*1.6 + 8.) * .04;   // the moon's glittering path across the sea at night
    // whitecaps on open water: crests break where the short waves pile onto the swell; more of them under a stormy sky.
    // Each scale fades in only once it spans a few pixels, so from orbit the sea stays clean.
    float wind = .3 + .7*smoothstep(.35, .85, uCloud);
    float crest = w1.x*.5 + w2.x*.6*smoothstep(1e-4, 3e-5, wf) + w3.x*.3*smoothstep(2.5e-5, 8e-6, wf);
    float cap = smoothstep(.26 - .1*wind, .52, crest) * smoothstep(2.5e-4, 5e-5, wf) * smoothstep(.002, .02, depth);
    if (cap > 0.){                                                       // torn, lacy foam rather than solid patches
      float lace = vnoise(nw*60000. + vec3(uTime*.4, 0., 0.)) * mix(.5, 1., smoothstep(8e-6, 2.5e-6, wf)) + vnoise(nw*170000. - vec3(0., uTime*.6, 0.)) * .5 * smoothstep(5e-6, 1.5e-6, wf);
      cap *= smoothstep(.2, .65, lace + cap*.5);
    }
    col = mix(col, vec3(.88, .92, .95) * (max(dl, 0.)*.9*sTw + .06) * day + uAtm*.05*day, cap * .65);
    col += vec3(.05, .45, .7) * bloom * (1. - smoothstep(-.15, .05, dl)) * (.25 + .2*sin(uTime*.6 + w1.x*4.));   // bioluminescence at night
#ifndef NO_LIFE
    // fish: schools in the shallows, dark slivers swimming in step, seen from low flight
    if (uLife > 1.5 && solid && depth < .02){
      float fw = smoothstep(4e-5, 1.2e-5, wf);
      float sch = fw > 0. ? smoothstep(.2, .55, noiseT(nw*2600. + uSeed + vec3(uTime*.012, 0., uTime*.008)).x) * smoothstep(.0004, .002, depth) * smoothstep(.02, .007, depth) : 0.;
      if (sch > 0.){
        vec3 sw = normalize(vec3(.8, .1, .55)); sw -= nw*dot(sw, nw); sw = normalize(sw);
        vec3 q = nw*60000. - sw*uTime*.5, ci = floor(q), hf = hash33(ci + uSeed.zxy);
        if (hf.x < .7){
          vec3 e = q - (ci + .5 + (hf.yzx - .5)*.5) - sw*sin(uTime*2. + hf.y*9.)*.05; e -= nw*dot(e, nw);
          float al = dot(e, sw), ac = length(e - sw*al), px = wf*60000.;
          float fish = smoothstep(.13 + px, .13 - px, length(vec2(al, ac*2.8)));
          col -= body * (1. - fres) * .7 * fish * sch * fw;                                  // only the light from below the surface
        }
      }
    }
#endif
    float foam = solid ? smoothstep(.006, .0, depth) * (.55 + .45*sin(uTime*1.3 + w1.x*6. + depth*900.)) : 0.;
    col = mix(col, vec3(.92) * (max(dl, 0.)*.9 + .05), foam * .55 * smoothstep(.06, .001, tW));
    tEnd = tW;
  } else if (solid){
    vec3 emis = vec3(0.); float shiny = 0., dl = dot(n, uSun);
    gCav = cav; gSun = uSun; gCamN = normalize(uCam);
#ifdef NO_ALBEDO
    vec3 alb = vec3(.4);
#else
    vec3 alb = surfaceAlbedo(n, h, N, emis, shiny, rough);
#endif
    float ao = uType == 6 ? 1. : clamp(1. + cav, .45, 1.08);
    // close up: tree clumps and crowns (or rock grain), two octaves past the geometry, shading only
    float f13 = smoothstep(1.4e-5, 5e-6, gFoot), f15 = smoothstep(3.5e-6, 1.2e-6, gFoot);
    if (uType != 6 && f13 > 0. && h > uSea + .0005){
      vec3 q = n - uCamN;
      vec4 c13 = noiseT(uMic13*q + uMicO13), c15 = f15 > 0. ? noiseT(uMic15*q + uMicO15) : vec4(0.);
      float crowns = rough;
      vec3 gm = (transpose(uMic13) * c13.yzw) * (f13 * (.06 + .3*crowns) / 49330.) + (transpose(uMic15) * c15.yzw) * (f15 * (.05 + .35*crowns) / 203300.);
      N = normalize(N - (gm - n*dot(gm, n)));
      float k = c13.x*f13*(.1 + .45*crowns) + c15.x*f15*(.08 + .5*crowns);
      alb *= 1. + k;
      ao *= 1. - crowns * f13 * .25 * clamp(.5 - c13.x, 0., 1.);                     // gaps between crowns are shaded
    }
    float dN = max(dot(N, uSun), 0.);
    float sh = 1.;
#ifndef NO_SHADOW
    if (uType != 6 && dN > 0. && dl > -.05 && tEnd < .6) sh = mix(1., shadowRay(P + n*(2e-6 + HMAX*.012), uSun), smoothstep(.6, .25, tEnd));
#endif
    vec3 csn = normalize(n + uSun*.012); float cs = uCloud <= 0. ? 1. : 1. - cloudDensityW(csn, cloudWarp0(csn), 4) * .55;
    float day = smoothstep(-.12, .22, dl);
    vec3 sT = sunTint(P);
    vec3 sky = (uAtm*.16*uAtmDen + .02) * (.6 + .4*dot(N, n));                       // sky dome
    vec3 bounce = alb * uSunCol * max(dl, 0.) * .05 * (1. - dot(N, n));              // light bounced off the surrounding ground
    // the companion: a second, unshadowed light of its own colour (it reddens near the horizon like the sun)
    vec3 l2 = uL2C * max(dot(N, uL2D), 0.) * smoothstep(-.05, .15, dot(n, uL2D)) * cs;
    col = alb * (uSunCol * sT * dN * sh * cs * day * 1.15 + l2 + (sky * mix(vec3(1.), sT, .35) * day + bounce) * ao + uMoonC * max(dot(N, uMoonL), 0.) * cs * (1. - day)) * mix(1., ao, .35);
    if (shiny > 0.){ vec3 rf = reflect(rd, N); col += uSunCol * sT * pow(max(dot(rf, uSun), 0.), 80.) * shiny * sh * day;
      col += (uAtm*.3*uAtmDen + .025) * shiny * (.25 + .75*pow(1. - max(dot(-rd, N), 0.), 4.)) * day * .6; }   // the sky's sheen
    col += emis * (uType == 4 ? .8 + .2*(1. - day) : .5 + .5*(1. - day));
    col += vec3(1., .72, .38) * cityLights(n, h) * (1. - smoothstep(-.18, .08, dl)) * 1.6;
    // mist pooling in valleys and over the lowlands while the sun is low, on worlds with water (not every one)
    if (hasWater() && uAtmDen > 0.){
      float low = max(smoothstep(.012, .0, h - uSea), smoothstep(-.03, -.25, cav) * smoothstep(.12, .01, h - uSea)) * smoothstep(.1, .8, vnoise(n*500. + uTime*.004)*.6 + vnoise(n*1700.)*.4);
      float mist = low * smoothstep(.32, .05, dl) * smoothstep(-.14, .02, dl) * (1. - exp(-tEnd*60.)) * smoothstep(.2, .55, fract(uSeed.x*7.13));
      col = mix(col, uSunCol * sT * (max(dl, 0.)*2.2 + .05) + uAtm*(.06 + .2*smoothstep(-.12, .1, dl)) + .01, mist * .55);
    }
#ifndef NO_LIFE
    // fireflies over living land at night, mostly in the woods: drifting sparks that pulse on and off
    if (uLife > 1.5 && hasWater() && h > uSea + .001 && day < .6){
      float ff = smoothstep(1.6e-5, 5e-6, gFoot);
      if (ff > 0.){
        vec3 q = n*30000., ci = floor(q), hh = hash33(ci + uSeed.yxz*2.3);
        if (hh.x < .22*(rough + .2)){
          vec3 c0 = ci + .5 + (hh.zxy - .5)*.6 + .13*vec3(sin(uTime*.7 + hh.y*20.), sin(uTime*.5 + hh.z*20.), cos(uTime*.6 + hh.x*20.));
          vec3 e = q - c0; e -= rd*dot(e, rd);                                      // offset across the line of sight: round sparks, not decals
          float rr = max(.014, tEnd*uPix*30000.*1.1);                               // about a pixel, larger only close up
          float glow = exp(-dot(e, e)/(rr*rr)) * max(sin(uTime*(1.1 + hh.y*1.6) + hh.z*30.)*1.7 - .7, 0.);
          col += vec3(.72, 1., .32) * glow * ff * (1. - day) * 6.;
        }
      }
    }
#endif
  }
  // moons: lit discs with their phase and dark seas, darkened (and reddened through an atmosphere) in the planet's shadow.
  // Drawn wherever they are nearer than what the ray hit, so seen from orbit they also pass in front of the planet.
  for (int i = 0; i < 4 + uZero; i++){
    vec3 A = uBodyA[i];
    if (A.x <= 0. || A.z >= tEnd) continue;
    vec3 D = uBodyD[i];
    float ang = length(rd - D), px = max(uPix*1.2, 2e-5);            // chord ≈ angle at these sizes
    // the glow of the air around a bright moon, by its lit fraction
    if (!solid && !water && uAtmDen > 0.) col += uBodyC[i] * uSunCol * (.5 - .5*dot(D, uSun)) * (1. - A.y) * exp(-max(ang - A.x, 0.)/(A.x*2.2)) * .035 * min(uAtmDen, 1.);
    if (ang > A.x + px) continue;
    float cov = smoothstep(A.x + px, A.x - px, ang);
    vec2 ts = sphere(-D, rd, sin(A.x));
    vec3 nn = ts.y > 0. ? normalize(rd*ts.x - D) : normalize(rd - D*dot(rd, D));
    vec3 tq = uSkyR * nn + float(i)*7.3;
    float mare = smoothstep(.36, .62, fbm(tq*2.1, 4));
    vec3 alb = uBodyC[i] * (1.05 - .45*mare) * (.86 + .28*vnoise(tq*19.));
    float lit = max(dot(nn, uSun), 0.);
    vec3 shade = mix(vec3(1.), uAtmDen > 0. ? vec3(.1, .035, .02) : vec3(.006), A.y);
    vec3 cB = alb * (uSunCol * lit * 1.7 * shade + .004);
    col = mix(col, cB, cov); vis *= 1. - cov;
    if (cov > .5) tEnd = A.z;
  }
  if (uRings > 0. && abs(rd.y) > 1e-5){
    float tr = -ro.y / rd.y;
    if (tr > 0. && tr < tEnd){ vec3 pr = ro + rd*tr; vec4 rc = ringSample(length(pr.xz), tr*uPix / max(abs(rd.y), .01));
      if (rc.a > 0.){ vec2 sh = sphere(pr, uSun, 1.); rc.rgb *= (sh.y > 0. ? .05 : 1.) * (.3 + .9*abs(uSun.y)) * uSunCol; col = rc.rgb + col*(1. - rc.a); vis *= 1. - rc.a; } }
  }
  // clouds: the shell crossings in front of the surface, lit with a density gradient toward the sun for volume
#ifndef NO_CLOUDS
  if (uCloud > 0.){
    float RC = 1. + HMAX*1.05;
    vec2 tc = sphere(ro, rd, RC);
    if (tc.y > 0.){
      bool below = camR < RC;
      float limb = smoothstep(0., 2.5*max(tc.x, 1e-4)*uPix, RC - sqrt(max(dot(ro, ro) - dot(ro, rd)*dot(ro, rd), 0.)));   // anti-aliased shell edge
      for (int k = 1; k >= uZero; k--){
        float t = k == 0 ? tc.x : tc.y;
        if (t <= 0. || t >= tEnd) continue;
        vec3 pc = normalize(ro + rd*t);
        gFoot = t * uPix / max(abs(dot(rd, pc)), .05);
        vec3 cw = cloudWarp(pc);
        float cd = cloudDensityW(pc, cw, t < .05 ? 7 : 6);
        if (cd <= 0.) continue;
        float cl = cloudDensityW(normalize(pc + uSun*.008), cw, 4);
        float puff = clamp(.55 + (cd - cl)*1.6, .2, 1.25);
        float dl = dot(pc, uSun), day = smoothstep(-.1, .25, dl);
        float near = smoothstep(.0004, .015, t);
        float silver = pow(max(dot(rd, uSun), 0.), 8.) * (1. - cd) * .6;             // forward scattering at thin edges
        vec3 cc = uCloudCol * (max(dl, 0.)*.95*puff * (below ? .55 + .45*(1. - cd) : 1.) + .05 + silver) * day * uSunCol * sunTint(pc*RC) + uAtm*.06*day;
#ifndef NO_LIGHTNING
        // lightning: now and then a storm cell flashes inside thick cloud on the night side
        if (hasWater() && cd > .5 && day < .5){
          vec3 lq = pc*50., lc = floor(lq); float lh = hash13(lc + uSeed);
          if (lh < .06*uCloud){
            float ft = fract(uTime*.3 + lh*97.);
            float fl = smoothstep(0., .004, ft) * smoothstep(.05, .015, ft) * (.55 + .45*sin(uTime*70. + lh*40.));
            cc += vec3(.72, .78, 1.) * fl * smoothstep(.5, .9, cd) * (1. - day) * 3.5 * exp(-length(lq - lc - .5)*2.5);
          }
        }
#endif
        float a = cd * .93 * near * limb;
        col = mix(col, cc, a); vis *= 1. - a;
      }
    }
  }
#endif
  vec3 trans = vec3(1.), ins = vec3(0.);
#ifndef NO_SCATTER
  ins = scatter(ro, rd, tEnd, trans);
#endif
  col = col * trans + ins;
  // aurora: rendered by its own half-resolution pass (FS_AURORA, kept out of this shader for its compile time); it is
  // in front of everything seen from above the emitting shell, and only in the open sky seen from below it
  if (uAurOn > 0.) col += texture(uAur, gl_FragCoord.xy / uLow).rgb * ((camR > 1.016 || !(solid || water)) ? 1. : 0.);
  // tone-mapped colour plus the light far past white (sun, glints, lava, lights) on top: the blit clips it for display and
  // blooms it, so only genuinely bright sources glow, not bright clouds or snow
  vec3 hc = col * 1.15;
  o = vec4(filmic(hc) + min(max(hc - 2.2, 0.) * .5, vec3(3.)), (solid || water) ? tEnd : -max(vis * dot(trans, vec3(.333)), 1e-4));
}`;


// ── aurora: curtains of glowing air on the night side around the magnetic poles, green below and red-violet above,
// their folds drifting and their rays flickering. Marched through the emitting shell at half the main pass's resolution;
// the planet's sphere hides what lies behind it, the main pass hides it behind terrain seen from below.
const FS_AURORA = GLSL_HEAD + GLSL_NOISE + GLSL_NOISE_SCALE + `
uniform mediump sampler3D uNoise;
vec4 noiseT(vec3 p){ return (texture(uNoise, p * NOISE_INV) * 2. - 1.) * NOISE_SCALE; }
uniform vec3 uCam, uFwd, uRight, uUp, uSun, uAurAx; uniform vec2 uTan, uLow; uniform float uAurora, uAurM, uTime;
out vec4 o;
void main(){
  vec2 ndc = gl_FragCoord.xy / uLow * 2. - 1.;
  vec3 ro = uCam, rd = normalize(uFwd + uRight*ndc.x*uTan.x + uUp*ndc.y*uTan.y), col = vec3(0.);
  float camR = length(ro);
  vec2 g = sphere(ro, rd, 1.); float tEnd = g.y > 0. && g.x > 0. ? g.x : 1e4;
  if (uAurora > 0.){
  const float AR0 = 1.016, AR1 = 1.05;
  vec2 a0 = sphere(ro, rd, AR1), a1 = sphere(ro, rd, AR0);
  if (a0.y > 0.){
    float s0 = max(a0.x, 0.), s1 = a0.y;
    // from above, the far half of the shell is hidden by the planet only for rays that hit it; fading that half out over
    // two pixels at the limb (instead of cutting the path) keeps the half-resolution layer from stair-stepping there
    float tc = -dot(ro, rd), farW = 1.;
    if (camR < AR0){ s0 = max(s0, a1.y); s1 = min(s1, tEnd); }  // from below the shell: start where the ray leaves the inner sphere
    else { float px = max(tc, .01) * 2. * uTan.y / uLow.y; farW = smoothstep(-px, px, length(ro + rd*tc) - 1.); }
    if (s1 > s0){
      vec3 e1 = normalize(cross(uAurAx, vec3(0., 0., 1.))), e2 = cross(uAurAx, e1);
      int NS = int(clamp((s1 - s0) / .006, 10., 28.));             // long grazing paths at the limb need more samples or they speckle
      float ds = (s1 - s0) / float(NS), jit = hash13(vec3(gl_FragCoord.xy, fract(uTime*7.3)*91. + 5.));
      vec3 au = vec3(0.);
      for (int i = 0; i < 28 + uZero; i++){
        if (i >= NS) break;
        float ts = s0 + ds*(float(i) + jit), wf = ts > tc && camR >= AR0 ? farW : 1.;
        vec3 p = ro + rd*ts; float r = length(p); vec3 q = p / r;
        float night = smoothstep(.2, -.25, dot(q, uSun));
        float m = dot(q, uAurAx), phi = atan(dot(q, e2), dot(q, e1));
        vec4 nz = noiseT(vec3(phi*1.27, uTime*.02, sign(m)*2.5));                    // x: slow folds; yzw: fast variation for the rays
        float fold = .014*sin(phi*6. + uTime*.07 + sign(m)*2.) + .008*nz.x;
        float ov = exp(-pow((abs(m) - uAurM - fold)/.02, 2.)) * night;
        if (ov > .02){
          float hh = clamp((r - AR0)/(AR1 - AR0), 0., 1.);
          float rays = .35 + 1.3*pow(clamp(noiseT(vec3(phi*25.5, uTime*.15, sign(m)*1.5)).x*.6 + .5, 0., 1.), 2.);
          vec3 ac = mix(vec3(.12, 1., .4), vec3(.75, .16, .45), smoothstep(.25, .85, hh));
          au += ac * ov * rays * smoothstep(0., .08, hh) * exp(-hh*1.6) * wf;
        }
      }
      col += au * ds * uAurora * 14.;
    }
  }
}
  o = vec4(col, 1.);
}`;

// single pixel: terrain height under the camera, packed into two bytes
const FS_PROBE = GLSL_HEAD + GLSL_NOISE + GLSL_PLANET + GLSL_BAKED + `
uniform vec3 uDir; out vec4 o;
void main(){ float h = heightAt(normalize(uDir), 14.); if (hasWater()) h = max(h, uSea);
  float hi = floor(h*255.)/255.; o = vec4(hi, (h - hi)*255., cloudDensity(normalize(uDir), 5), 1.); }   // b: cloud cover overhead (rain, snow)`;

// Catmull-Rom from 9 bilinear taps (shared by the resolve and the plain upscale)
const GLSL_CATMULL = `
vec4 catmullRom(sampler2D tex, vec2 uv, vec2 size){
  vec2 sp = uv * size, t1 = floor(sp - .5) + .5, f = sp - t1;
  vec2 w0 = f*(-.5 + f*(1. - .5*f)), w1 = 1. + f*f*(-2.5 + 1.5*f), w2 = f*(.5 + f*(2. - 1.5*f)), w3 = f*f*(-.5 + .5*f);
  vec2 w12 = w1 + w2, t0 = (t1 - 1.)/size, t3 = (t1 + 2.)/size, t12 = (t1 + w2/w12)/size;
  vec4 r = texture(tex, vec2(t0.x, t0.y))*w0.x*w0.y + texture(tex, vec2(t12.x, t0.y))*w12.x*w0.y + texture(tex, vec2(t3.x, t0.y))*w3.x*w0.y
         + texture(tex, vec2(t0.x, t12.y))*w0.x*w12.y + texture(tex, vec2(t12.x, t12.y))*w12.x*w12.y + texture(tex, vec2(t3.x, t12.y))*w3.x*w12.y
         + texture(tex, vec2(t0.x, t3.y))*w0.x*w3.y + texture(tex, vec2(t12.x, t3.y))*w12.x*w3.y + texture(tex, vec2(t3.x, t3.y))*w3.x*w3.y;
  return vec4(max(r.rgb, 0.), r.a);           // alpha may carry signed data
}
`;

// ── temporal upsampling: each output pixel accumulates the jittered low-resolution samples that land near it,
// reprojected with the hit distance, the history clipped to the neighbourhood's colour box (variance clipping in YCoCg) ──
const FS_RESOLVE = GLSL_HEAD + GLSL_CATMULL + `
uniform highp sampler2D uCur, uHist;
uniform vec2 uLow, uOut, uJit, uTan; uniform vec3 uFwd, uRight, uUp, uPFwd, uPRight, uPUp, uD; uniform float uValid;
out vec4 o;
vec3 toY(vec3 c){ return vec3(.25*c.r + .5*c.g + .25*c.b, .5*c.r - .5*c.b, -.25*c.r + .5*c.g - .25*c.b); }
vec3 fromY(vec3 y){ return vec3(y.x + y.y - y.z, y.x + y.z, y.x - y.y - y.z); }
void main(){
  vec2 uv = gl_FragCoord.xy / uOut;
  vec2 lp = uv*uLow - uJit;                       // sample space: low-res texel i holds the sample taken at i + .5
  ivec2 ic = ivec2(floor(lp)), lim = ivec2(uLow) - 1;
  vec2 dl = (lp - vec2(ic) - .5) * (uOut / uLow);  // offset of the nearest sample, in output pixels
  vec3 m1 = vec3(0.), m2 = vec3(0.); float tMin = 1e9, aMin = 1., aMax = 0.; vec4 c0 = vec4(0.);
  for (int k = 0; k < 9; k++){
    ivec2 q = clamp(ic + ivec2(k - (k/3)*3 - 1, k/3 - 1), ivec2(0), lim);
    vec4 c = texelFetch(uCur, q, 0); vec3 y = toY(c.rgb);
    float t = c.a > 0. ? c.a : 1e4; c.a = c.a > 0. ? 0. : -c.a;          // unpack: distance, sky visibility
    m1 += y; m2 += y*y; aMin = min(aMin, c.a); aMax = max(aMax, c.a);
    if (k == 4) c0 = c;
    tMin = min(tMin, t);
  }
  vec4 cs = vec4(catmullRom(uCur, lp / uLow, uLow).rgb, c0.a);    // smooth current estimate at this pixel
  float w = exp(-dot(dl, dl) * 2.2);              // how well the nearest sample represents this pixel
  vec4 res = cs;                                  // no history: the smooth upscale
  if (uValid > 0.){
    vec2 nd = uv*2. - 1.;
    vec3 rd = normalize(uFwd + uRight*nd.x*uTan.x + uUp*nd.y*uTan.y);
    vec3 X = rd*tMin + uD; float z = dot(X, uPFwd);
    if (z > 0.){
      vec2 pp = vec2(dot(X, uPRight) / (z*uTan.x), dot(X, uPUp) / (z*uTan.y)) * .5 + .5;
      if (all(greaterThan(pp, vec2(0.))) && all(lessThan(pp, vec2(1.)))){
        vec4 hc = catmullRom(uHist, pp, uOut);
        vec3 mu = m1 / 9., sig = sqrt(max(m2/9. - mu*mu, 0.));
        float motion = length((pp - uv) * uOut);
        float gam = mix(1.4, .9, clamp(motion*.25, 0., 1.));
        vec3 lo = min(mu - sig*gam, toY(c0.rgb)), hi = max(mu + sig*gam, toY(c0.rgb));
        vec3 hy = toY(hc.rgb), ce = (lo + hi)*.5, ex = max((hi - lo)*.5, vec3(1e-4)), v = hy - ce;   // clip toward the box centre
        float m = max(max(abs(v.x)/ex.x, abs(v.y)/ex.y), abs(v.z)/ex.z);
        if (m > 1.) hy = ce + v/m;
        vec4 hist = vec4(fromY(hy), clamp(hc.a, aMin, aMax));
        // the sample is blended in by how close it landed; the smooth upscale only trickles in, to heal never-hit pixels
        res = mix(mix(hist, cs, .012 + clamp(motion*.01, 0., .1)), c0, w * (.3 + clamp(motion*.02, 0., .2)));
      }
    }
  }
  o = max(res, 0.);
}`;

// to the screen: history (or a Catmull-Rom upscale without TAA), full-resolution stars where the sky shows, dither
const FS_BLIT = GLSL_HEAD + GLSL_NOISE + GLSL_SKY + GLSL_CATMULL + `
uniform sampler2D uTex; uniform vec2 uTexSize, uRes, uTan; uniform vec3 uFwd, uRight, uUp; uniform float uDirect, uBloom, uEV; out vec4 o;
uniform vec3 uPtD[6], uPtC[6];      // the other planets of the system: directions and brightness (points, drawn at full resolution)
uniform vec3 uS2D, uS2C; uniform float uS2R;   // a binary's companion star: direction, colour, angular radius (0 = none)
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec4 s;
  vec3 c;
  if (uDirect > 0.){
    // temporal history: restore the contrast the accumulation softens (unsharp mask, clamped to the neighbours: no halos)
    ivec2 p = ivec2(gl_FragCoord.xy), mx = ivec2(uTexSize) - 1;
    s = texelFetch(uTex, p, 0);
    vec3 a = texelFetch(uTex, clamp(p + ivec2(1, 0), ivec2(0), mx), 0).rgb, b = texelFetch(uTex, clamp(p - ivec2(1, 0), ivec2(0), mx), 0).rgb;
    vec3 d = texelFetch(uTex, clamp(p + ivec2(0, 1), ivec2(0), mx), 0).rgb, e = texelFetch(uTex, clamp(p - ivec2(0, 1), ivec2(0), mx), 0).rgb;
    vec3 lo = min(min(min(a, b), min(d, e)), s.rgb), hi = max(max(max(a, b), max(d, e)), s.rgb);
    c = clamp(s.rgb + (s.rgb*4. - a - b - d - e) * .32, lo, hi);
  } else { s = catmullRom(uTex, uv, uTexSize); c = s.rgb; }
  c = min(c, vec3(1.));                                           // values above 1 are the bloom's light (see the planet shader)
  float vis = uDirect > 0. ? s.a : clamp(-s.a, 0., 1.);            // history holds visibility; the raw target holds −visibility
  float dark = clamp(vis, 0., 1.) * clamp(1. - dot(c, vec3(.4)) * 3., 0., 1.);
  vec2 nd = uv*2. - 1.; vec3 rd = normalize(uFwd + uRight*nd.x*uTan.x + uUp*nd.y*uTan.y);
  if (uS2R > 0. && vis > .002){                                   // the second sun: a disc, its glare, and a wide warm halo
    float a = acos(clamp(dot(rd, uS2D), -1., 1.)), v = clamp(vis, 0., 1.);
    c += uS2C * (smoothstep(uS2R, uS2R*.7, a) * 2. + exp(-a/uS2R*.45) * .18 + exp(-a*9.) * .05) * v;
  }
  if (dark > .004){ c += tonemap(starfield(rd, 1./uRes.y)) * dark;
    float pix = 2.*uTan.y / uRes.y;
    for (int i = 0; i < 6; i++){ float a = length(rd - uPtD[i]) / pix; c += uPtC[i] * (exp(-a*a*1.4) + exp(-a*.8)*.035) * dark; }
  }
  // bloom: the bright part of the image's mip chain (levels 2..6, four bilinear taps each so the coarse levels stay smooth)
  // spreads light around the sun, lava, city lights and the lit atmosphere rim
  if (uBloom > 0.){
    vec3 bl = vec3(0.); float wsum = 0.;
    for (int k = 0; k < 5; k++){
      float lod = 2. + float(k); vec2 px = exp2(lod) * .5 / uTexSize;
      vec3 m = (textureLod(uTex, uv + px, lod).rgb + textureLod(uTex, uv - px, lod).rgb
              + textureLod(uTex, uv + vec2(px.x, -px.y), lod).rgb + textureLod(uTex, uv + vec2(-px.x, px.y), lod).rgb) * .25;
      float wk = 1. / (1. + float(k)*.5);
      bl += max(m - .95, 0.) * wk; wsum += wk;
    }
    c += bl / wsum * uBloom;
  }
  // photo mode exposure: undo the tone curve, scale by 2^EV, apply it again (so highlights roll off instead of clipping)
  if (uEV != 0.){ vec3 l = min(pow(max(c, 0.), vec3(2.2)), vec3(.996)); c = pow(1. - exp(log(1. - l) * exp2(uEV)), vec3(1./2.2)); }
  vec2 vq = (uv*2. - 1.) * vec2(.8, 1.);
  c *= 1. - .2*pow(clamp(dot(vq, vq)*.5, 0., 1.), 1.5);            // soft vignette
  c += (hash13(vec3(gl_FragCoord.xy, 3.7)) - .5) / 255.;
  o = vec4(c, 1.);
}`;

// hyperspace warp
const FS_WARP = GLSL_HEAD + GLSL_NOISE + `
in vec2 vUv; uniform float uT, uAspect; uniform vec3 uTint; out vec4 o;
void main(){
  vec2 p = (vUv - .5) * vec2(uAspect, 1.);
  float r = length(p), a = atan(p.y, p.x);
  float lanes = 420.;
  float id = floor((a / 6.2832 + .5) * lanes);
  float h = hash13(vec3(id, 1., 2.)), h2 = hash13(vec3(id, 5., 9.));
  float speed = pow(uT, 2.2) * 6.;
  float head = fract(h2 + speed*(.4 + h)) * 1.4;
  float len = .05 + uT*uT*.9;
  float s = smoothstep(head - len, head, r) * smoothstep(head + .01, head, r) * step(.55, h);
  float fade = smoothstep(0., .2, uT) * smoothstep(1., .85, uT);
  vec3 c = mix(vec3(.6, .75, 1.), uTint, h2) * s * fade * 2.;
  c += vec3(1.) * smoothstep(.78, .98, uT) * (1. - r*.5) * 1.3;
  c += uTint * exp(-r*6.) * uT * .6;
  o = vec4(c, clamp(max(max(c.r, c.g), c.b), 0., 1.));
}`;

// the supermassive black hole at the galaxy's centre: rays are bent around it (the photon-orbit equation of a
// Schwarzschild hole, integrated in flat space: a = −1.5 h² r / |r|⁵ in units of the Schwarzschild radius), the scene behind
// is re-sampled along the bent ray (gravitational lensing, the Einstein ring), and a thin accretion disc is crossed twice or
// more, which shows its far side folded over the top of the shadow. Doppler beaming brightens the approaching side.
const FS_BH = GLSL_HEAD + GLSL_NOISE + `
uniform sampler2D uScene; uniform mat4 uInvVP, uVP; uniform vec3 uCam; uniform vec2 uRes; uniform float uRs, uTime; uniform mat3 uDiskR; out vec4 o;
vec3 disc(float t){ return mix(mix(vec3(1., .28, .05), vec3(1., .72, .4), smoothstep(.1, .55, t)), vec3(.8, .88, 1.), smoothstep(.6, 1.2, t)); }
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec3 bg = texture(uScene, uv).rgb;
  vec4 w = uInvVP * vec4(uv*2. - 1., 1., 1.); vec3 rd = normalize(w.xyz/w.w - uCam);
  const float RIN = 160.;
  vec3 p = (uCam / uRs) * uDiskR, v = rd * uDiskR;                // to the disc frame (uDiskR's columns are its axes)
  float tc = -dot(p, v), b2 = dot(p, p) - tc*tc;
  if (dot(p, p) > RIN*RIN && (tc < 0. || b2 > RIN*RIN)){
    // far rays: the weak-field deflection 2 r_s / b (continuous with the integrated rays at the sphere's edge)
    if (tc > 0.){ vec3 pc = p + v*tc; vec3 dw = normalize(uDiskR * (v - pc / sqrt(b2) * 2. / sqrt(b2)));
      vec4 c = uVP * vec4(uCam + dw * 50., 1.); if (c.w > 0.) bg = texture(uScene, clamp(c.xy / c.w * .5 + .5, vec2(.001), vec2(.999))).rgb; }
    o = vec4(bg, 1.); return; }
  if (dot(p, p) > RIN*RIN) p += v * (tc - sqrt(RIN*RIN - b2));
  float h2 = dot(cross(p, v), cross(p, v));
  vec3 acc = vec3(0.); float T = 1.; bool cap = false;
  for (int i = 0; i < 260 + uZero; i++){
    float r = length(p);
    if (r < 1.){ cap = true; break; }
    if (r > RIN && dot(p, v) > 0.) break;
    float dt = clamp(.09*r*smoothstep(.9, 2.2, r) + .03, .03, 12.);
    vec3 q = p;
    v += -1.5 * h2 * p / pow(r, 5.) * dt; p += v * dt;
    if (q.y * p.y < 0.){                                           // crossed the disc plane
      vec3 x = mix(q, p, q.y / (q.y - p.y)); float rx = length(x.xz);
      if (rx > 2.6 && rx < 16.){
        float ang = atan(x.z, x.x) - uTime * 3.2 * pow(rx, -1.5) * .35;   // Keplerian shear: the inner disc turns faster
        vec2 cs = vec2(cos(ang), sin(ang));                          // periodic in the angle: no seam
        float n = fbm(vec3(log(rx)*7., cs*1.6), 4), n2 = vnoise(vec3(rx*4.5, cs*5.));
        float dens = smoothstep(2.6, 4.4, rx) * smoothstep(15., 7., rx) * (.12 + 1.5*n*n*n + .3*n2*n2) * smoothstep(12., 6., rx);
        vec3 vel = normalize(vec3(-x.z, 0., x.x));
        float beta = min(.62, sqrt(.5 / (rx - 1.))), g = sqrt(1. - beta*beta) / (1. - beta * dot(vel, -normalize(v)));
        float tq = pow(3. / rx, .75) * g * 1.25;
        float I = 5. * pow(3. / rx, 2.2) * g*g*g;
        float al = clamp(dens * .75, 0., 1.);
        acc += T * disc(tq) * I * al; T *= 1. - al;
        if (T < .02) break;
      }
    }
  }
  vec3 col = vec3(0.);
  if (!cap){
    vec3 dw = normalize(uDiskR * v);
    vec4 c = uVP * vec4(uCam + dw * 50., 1.);
    if (c.w > 0.){ vec2 su = c.xy / c.w * .5 + .5; col = texture(uScene, clamp(su, vec2(.001), vec2(.999))).rgb;
      col *= smoothstep(1.35, .95, max(abs(su.x - .5), abs(su.y - .5)) * 2.); }
    col *= 1. + .5 * smoothstep(3.6, 2.6, sqrt(h2));                // light piling up near the photon sphere
  }
  vec3 d = 1. - exp(-acc * 1.25);
  o = vec4(d + col * T, 1.);
}`;

// a landmark nebula, ray-marched as a volume once the camera is near it: emission (hydrogen red, oxygen teal near the
// hot cluster that blew its cavity, dark dust), reflection (blue starlight scattered by dust) or planetary (a thin shell
// around a white dwarf). Premultiplied: rgb = light, alpha = how much of the scene behind it the dust hides.
const FS_NEB = GLSL_HEAD + GLSL_NOISE + `
uniform mat4 uInvVP; uniform vec3 uCam, uC; uniform vec2 uRes; uniform float uR, uKind, uSeed, uA, uPix; out vec4 o;
void main(){
  vec2 uv = gl_FragCoord.xy / uRes; vec4 w = uInvVP * vec4(uv*2. - 1., 1., 1.); vec3 rd = normalize(w.xyz/w.w - uCam);
  vec3 ro = (uCam - uC) / uR; vec2 ts = sphere(ro, rd, 1.);
  if (ts.y < 0.) discard;
  float t0 = max(ts.x, 0.), dt = (ts.y - t0) / 40., jit = hash13(vec3(gl_FragCoord.xy, uSeed));
  vec3 acc = vec3(0.); float T = 1.;
  for (int i = 0; i < 40 + uZero; i++){
    vec3 p = ro + rd * (t0 + (float(i) + jit) * dt); float r = length(p);
    vec3 q = p * 2.3 + uSeed;
    float n = fbm(q, 5);
    if (uKind < .5){
      float dens = smoothstep(.38, .72, n + .3*(1. - r)) * smoothstep(1., .55, r) * smoothstep(.12, .42, r);
      vec3 ec = mix(vec3(1., .2, .3), vec3(.22, .85, .78), smoothstep(.6, .25, r) * .75);
      float dust = smoothstep(.6, .78, fbm(q*1.8 + 7.1, 4)) * smoothstep(1., .45, r);
      acc += T * ec * dens * dt * 2.4; T *= exp(-dust * dt * 7.);
    } else if (uKind < 1.5){
      float dens = smoothstep(.42, .8, n) * smoothstep(1., .25, r);
      acc += T * vec3(.32, .52, 1.) * dens * dt * 1.1 / (.2 + r*r*3.); T *= exp(-dens * dt * 1.6);
    } else {
      float rr = r + (n - .5) * .16, sh = exp(-pow((rr - .62) / .085, 2.)) + .25*exp(-pow((rr - .4) / .2, 2.));
      acc += T * mix(vec3(.25, .9, .85), vec3(1., .28, .35), smoothstep(.52, .7, rr)) * sh * dt * 3.2 * (.55 + n);
    }
  }
  // the stars that light it: a young cluster, one bright blue star, or the white dwarf
  int ns = uKind < .5 ? 4 : 1;
  for (int k = 0; k < 4 + uZero; k++){
    if (k >= ns) break;
    vec3 s = ns > 1 ? (hash33(vec3(float(k), uSeed, 1.)) - .5) * .35 : vec3(0.);
    vec3 v = s - ro; float tt = dot(v, rd); if (tt <= 0.) continue;
    float a = length(v - rd*tt) / tt / uPix;
    vec3 sc = uKind > 1.5 ? vec3(.85, .92, 1.) : vec3(.75, .85, 1.);
    acc += sc * (exp(-a*a*.6) * 2.5 + exp(-a*.12) * .05) * (ns > 1 ? .6 + hash13(vec3(float(k), uSeed, 3.)) : 1.4);
  }
  o = vec4((1. - exp(-acc)) * uA, (1. - T) * uA);
}`;

// title-screen dimming, drawn in GL rather than as a full-screen translucent CSS layer over the canvas, which costs the
// compositor a full-screen blend every frame (in tests it tripled the time the shaders needed to compile behind the title)
const FS_DIM = GLSL_HEAD + `
in vec2 vUv; uniform float uA, uAspect; out vec4 o;
void main(){ vec2 p = (vUv - vec2(.5, .4)) / vec2(.5, .6); float d = clamp(length(p) * .7071, 0., 1.); o = vec4(0., 0., 0., mix(.2, .82, d) * uA); }`;
