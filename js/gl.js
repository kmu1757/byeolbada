"use strict";
// ───────────── WebGL2 helpers ─────────────
const canvas = document.getElementById('gl');
const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });

function compile(type, src, label){
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)){
    const log = gl.getShaderInfoLog(s), lines = src.split('\n');
    const m = /0:(\d+)/.exec(log), ln = m ? +m[1] : 0;
    throw new Error(`[${label}] ${log}\n` + lines.slice(Math.max(0, ln - 3), ln + 2).map((l, i) => `${ln - 2 + i}: ${l}`).join('\n'));
  }
  return s;
}
function program(vs, fs, label){
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs, label + '.vs')); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs, label + '.fs'));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`[${label}] link: ${gl.getProgramInfoLog(p)}`);
  const U = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++){ const info = gl.getActiveUniform(p, i); U[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name); }
  return { p, U, label };
}
// Non-blocking compile (KHR_parallel_shader_compile). poll() returns the program once linked, else null.
const PAR_EXT = gl.getExtension('KHR_parallel_shader_compile');
function programAsync(vs, fs, label){
  const p = gl.createProgram(), v = gl.createShader(gl.VERTEX_SHADER), f = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(v, vs); gl.shaderSource(f, fs); gl.compileShader(v); gl.compileShader(f);
  gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
  let done = null;
  return { label, poll(){
    if (done) return done;
    if (PAR_EXT && !gl.getProgramParameter(p, PAR_EXT.COMPLETION_STATUS_KHR)) return null;
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)){
      for (const [s, src, k] of [[v, vs, 'vs'], [f, fs, 'fs']]) if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) compile(k === 'vs' ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER, src, label + '.' + k);
      throw new Error(`[${label}] link: ${gl.getProgramInfoLog(p)}`);
    }
    const U = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++){ const info = gl.getActiveUniform(p, i); U[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name); }
    return (done = { p, U, label });
  } };
}
// set uniforms by name with type inferred from value
function setU(P, vals){
  for (const k in vals){
    const loc = P.U[k]; if (loc == null) continue;
    const v = vals[k];
    if (typeof v === 'number') gl.uniform1f(loc, v);
    else if (v && v.i !== undefined) gl.uniform1i(loc, v.i);
    else if (v.length === 2) gl.uniform2fv(loc, v);
    else if (v.length === 3) gl.uniform3fv(loc, v);
    else if (v.length === 4) gl.uniform4fv(loc, v);
    else if (v.length === 9) gl.uniformMatrix3fv(loc, false, v);
    else if (v.length === 16) gl.uniformMatrix4fv(loc, false, v);
    else gl.uniform3fv(loc, v); // arrays of vec3
  }
}
const I = i => ({ i });
const emptyVAO = gl.createVertexArray();
function drawFull(){ gl.bindVertexArray(emptyVAO); gl.drawArrays(gl.TRIANGLES, 0, 3); }
function drawQuad(){ gl.bindVertexArray(emptyVAO); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
function makeVAO(attribs){ // [{data, size}]
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  attribs.forEach((a, i) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, a.data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, a.size, gl.FLOAT, false, 0, 0); });
  gl.bindVertexArray(null); return vao;
}
function makeTarget(w, h){
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { t, f, w, h };
}
function freeTarget(T){ if (!T) return; gl.deleteTexture(T.t); gl.deleteFramebuffer(T.f); }
// float render targets
const FLOAT_LINEAR = !!gl.getExtension('OES_texture_float_linear');
const COLOR_FLOAT = !!gl.getExtension('EXT_color_buffer_float');
const HALF_RENDER = COLOR_FLOAT || !!gl.getExtension('EXT_color_buffer_half_float');
function makeCube(size, ifmt, fmt, type){
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_CUBE_MAP, t);
  for (let i = 0; i < 6; i++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, ifmt, size, size, 0, fmt, type, null);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_CUBE_MAP, w, gl.CLAMP_TO_EDGE);
  return t;
}
// baked terrain: A = (height, relief) at 32-bit when it can be filtered, B = accumulated erosion gradient (16-bit)
function makeBakeTargets(size){
  const a = makeCube(size, FLOAT_LINEAR ? gl.RG32F : gl.RG16F, gl.RG, FLOAT_LINEAR ? gl.FLOAT : gl.HALF_FLOAT);
  const b = makeCube(size, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
  return { a, b, f: gl.createFramebuffer(), size, bits: FLOAT_LINEAR ? 32 : 16 };
}
function makeTex(w, h, ifmt, fmt, type, filter){
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
function makeFB(texs){
  const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
  gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return ok ? f : null;
}
// Tileable 3D gradient noise (period NOISE_PERIOD cells, 8 texels per cell): rgba = (value, d/dx, d/dy, d/dz), 8-bit encoded
// with the ranges of NOISE_SCALE in shaders.js.
// One filtered fetch replaces eight hashes plus the quintic blend of procedural noise.
const NOISE_N = 64, NOISE_PERIOD = NOISE_N / 8;   // 2 MB: small enough to stay in the GPU caches
function makeNoise3D(P){
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_3D, t);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT);
  if (P){
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, NOISE_N, NOISE_N, NOISE_N, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.viewport(0, 0, NOISE_N, NOISE_N); gl.disable(gl.BLEND); gl.useProgram(P.p);
    for (let z = 0; z < NOISE_N; z++){
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, z);
      gl.uniform1f(P.U.uLayer, z); drawFull();
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(f);
  } else {                                              // CPU fallback: same noise, uploaded as floats
    const N = NOISE_N, data = new Uint8Array(N*N*N*4), G = new Float32Array(NOISE_PERIOD**3 * 3);
    let s = 12345; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; i < G.length; i++) G[i] = rnd()*2 - 1;
    const m = NOISE_PERIOD - 1, g = (x, y, z) => ((x & m) + (y & m)*NOISE_PERIOD + (z & m)*NOISE_PERIOD*NOISE_PERIOD) * 3;
    for (let z = 0, o = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++, o += 4){
      const px = (x + .5)/8, py = (y + .5)/8, pz = (z + .5)/8, ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
      const wx = px - ix, wy = py - iy, wz = pz - iz;
      const q = w => w*w*w*(w*(w*6 - 15) + 10), dq = w => 30*w*w*(w*(w - 2) + 1);
      const ux = q(wx), uy = q(wy), uz = q(wz);
      let v = 0, dx = 0, dy = 0, dz = 0;
      for (let c = 0; c < 8; c++){
        const cx = c & 1, cy = (c >> 1) & 1, cz = c >> 2, k = g(ix + cx, iy + cy, iz + cz);
        const fx = wx - cx, fy = wy - cy, fz = wz - cz, d = G[k]*fx + G[k+1]*fy + G[k+2]*fz;
        const bx = cx ? ux : 1 - ux, by = cy ? uy : 1 - uy, bz = cz ? uz : 1 - uz, sx = cx ? 1 : -1, sy = cy ? 1 : -1, sz = cz ? 1 : -1;
        v += d*bx*by*bz;
        dx += G[k]*bx*by*bz + d*sx*dq(wx)*by*bz; dy += G[k+1]*bx*by*bz + d*sy*dq(wy)*bx*bz; dz += G[k+2]*bx*by*bz + d*sz*dq(wz)*bx*by;
      }
      const enc = (x, s) => Math.round(clamp(x / s * .5 + .5, 0, 1) * 255);
      data[o] = enc(v, 1.2); data[o+1] = enc(dx, 3.5); data[o+2] = enc(dy, 3.5); data[o+3] = enc(dz, 3.5);
    }
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }
  return t;
}
// GPU timer (EXT_disjoint_timer_query_webgl2), when the browser exposes it
const TIMER = gl.getExtension('EXT_disjoint_timer_query_webgl2');
function GpuTimer(){
  const pending = []; let active = null, last = null;
  return {
    begin(){ if (!TIMER || active || pending.length > 3) return; active = gl.createQuery(); gl.beginQuery(TIMER.TIME_ELAPSED_EXT, active); },
    end(){ if (!active) return; gl.endQuery(TIMER.TIME_ELAPSED_EXT); pending.push(active); active = null; },
    poll(){ // -> latest GPU milliseconds or null
      while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)){
        const q = pending.shift(); const disjoint = gl.getParameter(TIMER.GPU_DISJOINT_EXT);
        if (!disjoint) last = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; gl.deleteQuery(q);
      }
      return last;
    },
    get supported(){ return !!TIMER; },
  };
}

// planet uniforms shared by system impostors, planet view and the probe
function planetUniforms(p, time){
  const v = p.vis;
  return { uType: I(v.type), uSeed: v.seed, uSea: v.sea, uMount: v.mount, uCrater: v.crater, uCloud: v.cloud, uCity: v.city,
           uAtmDen: v.atmDen, uWarp: v.warp, uTime: time, uCol: new Float32Array(v.col.flat()), uAtm: v.atm, uCloudCol: v.cloudCol,
           uRingCol: v.ringCol, uRings: p.rings ? 1 : 0, uLife: p.life || 0 };
}
