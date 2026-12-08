/* 케론볼 3D 뷰어 — lightweight WebGL1 renderer, no external libraries. */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ data */
  var MODELS = {}, STLS = {}, META = {}, waits = {};
  var DLPROM = {};
  function fire(k) { var a = waits[k]; if (a) { delete waits[k]; a.forEach(function (f) { f(); }); } }
  function once(k) { return new Promise(function (res) { (waits[k] = waits[k] || []).push(res); }); }

  window.KB = {
    model: function (d) { MODELS[d.key] = d; fire('m:' + d.key); },
    stl: function (d) { STLS[d.key] = d; fire('d:' + d.key); },
    meta: function (o) { for (var k in o) META[k] = o[k]; if (started) syncMeta(); }
  };

  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = function () { res(); };
      s.onerror = function () { rej(new Error(src)); };
      document.head.appendChild(s);
    });
  }
  function ensureModel(key) {
    if (MODELS[key]) return Promise.resolve(MODELS[key]);
    if (!MODELS_P[key]) MODELS_P[key] = loadScript('m_' + key + '.js').then(function () {
      return MODELS[key] || once('m:' + key).then(function () { return MODELS[key]; });
    });
    return MODELS_P[key];
  }
  var MODELS_P = {};
  function ensureSTL(key) {
    if (STLS[key]) return Promise.resolve(STLS[key]);
    if (!DLPROM[key]) DLPROM[key] = loadScript('d_' + key + '.js').then(function () {
      return STLS[key] || once('d:' + key).then(function () { return STLS[key]; });
    });
    return DLPROM[key];
  }

  /* ------------------------------------------------------------------ consts */
  var DESIGNS = [
    ['D_my_fidget', 'D', '내 피젯', 'MY FIDGET']
  ];
  var USES = [
    ['palm_decor_75mm', '75mm 장식', 'DECOR 75'],
    ['palm_keycap_75mm', '75mm 키캡', 'KEYCAP 75'],
    ['standard_keycap_22mm', '22mm 키캡', 'KEYCAP 22'],
    ['fidget_6key', '6키 외관', '6-KEY'],
    ['fidget_6key_cut', '속 단면', 'CUTAWAY'],
    ['fidget_6key_75', '75mm 6키', '6-KEY 75'],
    ['keycap_75mm', '75mm 키캡', 'KEYCAP 75'],
    ['keycap_22mm', '22mm 키캡', 'KEYCAP 22']
  ];
  /* D (my fidget) has its own two views; A-C exist in the first three uses. */
  var FIDGET_D = 'D_my_fidget', FIDGET_US = ['fidget_6key', 'fidget_6key_cut', 'fidget_6key_75', 'keycap_75mm', 'keycap_22mm'];
  function isFidgetUse(u) { return FIDGET_US.indexOf(u) >= 0; }
  function normUse(d, u) {
    if (d === FIDGET_D) return isFidgetUse(u) ? u : FIDGET_US[0];
    return isFidgetUse(u) ? 'palm_decor_75mm' : u;
  }
  var ALL_KEYS = [];
  FIDGET_US.forEach(function (u) { ALL_KEYS.push(FIDGET_D + '__' + u); });
  var RAD = Math.PI / 180;
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };

  /* ------------------------------------------------------------------ state */
  var S = {
    design: 'D_my_fidget', use: 'fidget_6key',
    az: 0, el: 6, dist: 1,
    taz: 0, tel: 6, tdist: 1,
    velAz: 0, velEl: 0,
    explode: 0, texplode: 0, look: 0, tlook: 0,
    drag: false, socket: false, touched: false
  };
  var curKey = '', view = null;
  var VIEWS = {};

  /* ------------------------------------------------------------------ gl */
  var canvas = document.getElementById('cv');
  var stage = document.getElementById('stage');
  var gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: true, depth: true, powerPreference: 'high-performance' })
        || canvas.getContext('experimental-webgl', { antialias: true, alpha: true, depth: true });
  var prog = null, U = {}, A = {};

  var VS = [
    'attribute vec3 aPos;',
    'attribute vec3 aNrm;',
    'uniform mat4 uProj;',
    'uniform mat4 uView;',
    'uniform mat4 uModel;',
    'uniform float uScale;',
    'uniform vec3 uOff;',
    'varying vec3 vN;',
    'varying vec3 vP;',
    'void main(){',
    '  vec4 wp = uModel * vec4(aPos * uScale + uOff, 1.0);',
    '  vP = wp.xyz;',
    '  vN = mat3(uModel) * aNrm;',
    '  gl_Position = uProj * uView * wp;',
    '}'
  ].join('\n');

  var FS = [
    'precision highp float;',
    'uniform vec3 uColor;',
    'uniform vec3 uEye;',
    'uniform float uFill;',
    'varying vec3 vN;',
    'varying vec3 vP;',
    'void main(){',
    '  vec3 N = normalize(vN);',
    '  vec3 V = normalize(uEye - vP);',
    '  if (dot(N, V) < 0.0) N = -N;',
    '  float up = 0.5 + 0.5 * N.z;',
    '  vec3 amb = mix(vec3(0.050,0.055,0.068), vec3(0.285,0.315,0.360), up);',
    '  vec3 L1 = normalize(vec3(-0.42,-0.55,0.74));',
    '  vec3 L2 = normalize(vec3(0.80,-0.26,0.14));',
    '  vec3 L3 = normalize(vec3(0.06,0.88,0.40));',
    '  float d1 = max(dot(N,L1),0.0);',
    '  float d2 = max(dot(N,L2),0.0);',
    '  float d3 = max(dot(N,L3),0.0);',
    '  float ndv = max(dot(N,V),0.0);',
    '  vec3 col = uColor * (amb',
    '    + vec3(1.00,0.972,0.930) * 0.78 * d1',
    '    + vec3(0.60,0.705,0.860) * 0.20 * d2',
    '    + vec3(0.84,0.895,1.000) * 0.12 * d3',
    '    + vec3(1.0,1.0,1.0) * uFill * ndv);',
    '  vec3 H = normalize(L1 + V);',
    '  col += vec3(1.0,0.98,0.95) * pow(max(dot(N,H),0.0), 46.0) * 0.13;',
    '  float fr = pow(1.0 - ndv, 3.0);',
    '  col += vec3(0.52,0.60,0.72) * fr * 0.08;',
    '  col = col / (1.0 + col * 0.30);',
    '  col = pow(max(col, 0.0), vec3(0.4545));',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function initGL() {
    if (!gl) return false;
    prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.bindAttribLocation(prog, 1, 'aNrm');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    ['uProj', 'uView', 'uModel', 'uScale', 'uOff', 'uColor', 'uEye', 'uFill'].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    return true;
  }

  /* ------------------------------------------------------------------ math */
  function perspective(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  }
  function lookAt(eye, center, up) {
    var zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
    var l = Math.hypot(zx, zy, zz); zx /= l; zy /= l; zz /= l;
    var xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    l = Math.hypot(xx, xy, xz); xx /= l; xy /= l; xz /= l;
    var yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1
    ]);
  }
  function mul(a, b) {
    var o = new Float32Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }
  function rotX(t) { var c = Math.cos(t), s = Math.sin(t); return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); }
  function rotZ(t) { var c = Math.cos(t), s = Math.sin(t); return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }

  /* ------------------------------------------------------------------ mesh */
  function b64buf(s) {
    var bin = atob(s), n = bin.length, u = new Uint8Array(n);
    for (var i = 0; i < n; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function hexLin(h) {
    var n = parseInt(h.slice(1), 16);
    var f = function (v) { return Math.pow(v / 255, 2.2); };
    return [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)];
  }

  function build(key) {
    var d = MODELS[key];
    if (!d) return null;
    var bmin = d.bb.slice(0, 3), bmax = d.bb.slice(3, 6);
    var size = [bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]];
    var c = [(bmin[0] + bmax[0]) / 2, (bmin[1] + bmax[1]) / 2, (bmin[2] + bmax[2]) / 2];
    var parts = d.parts.map(function (p) {
      var q = new Uint16Array(b64buf(p.q).buffer, 0, p.vert * 3);
      var pos = new Float32Array(p.vert * 3);
      for (var i = 0; i < p.vert; i++) {
        pos[i * 3] = bmin[0] + (q[i * 3] / 65535) * size[0] - c[0];
        pos[i * 3 + 1] = bmin[1] + (q[i * 3 + 1] / 65535) * size[1] - c[1];
        pos[i * 3 + 2] = bmin[2] + (q[i * 3 + 2] / 65535) * size[2] - c[2];
      }
      var nrm = new Int8Array(b64buf(p.n).buffer, 0, p.vert * 3);
      var idx = new Uint16Array(b64buf(p.i).buffer, 0, p.tri * 3);
      var bp = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bp); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
      var bn = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bn); gl.bufferData(gl.ARRAY_BUFFER, nrm, gl.STATIC_DRAW);
      var bi = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bi); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      return { pos: bp, nrm: bn, idx: bi, count: p.tri * 3, color: hexLin(p.c), off: p.e || null };
    });
    var rad = 0.5 * Math.max(size[0], size[1], size[2]);
    /* exploded size: every part pushed out by its own offset (parts that carry one) */
    var ex = [size[0] / 2, size[1] / 2, size[2] / 2];
    d.parts.forEach(function (p) {
      if (!p.e) return;
      for (var a = 0; a < 3; a++) ex[a] = Math.max(ex[a], size[a] / 2 * 0.45 + Math.abs(p.e[a]) + 6);
    });
    return { parts: parts, rad: rad, sizeX: size[0], sizeY: size[1], sizeZ: size[2], key: key,
      ex: [ex[0] * 2, ex[1] * 2, ex[2] * 2], perPart: d.parts.some(function (p) { return !!p.e; }) };
  }
  function getView(key) {
    if (!VIEWS[key]) VIEWS[key] = build(key);
    return VIEWS[key];
  }

  /* ------------------------------------------------------------------ render */
  var running = false, dirty = true;
  function kick() { dirty = true; if (!running) { running = true; requestAnimationFrame(loop); } }

  var FOV = 32 * RAD;

  function fitDist(view, aspect, fovUse) {
    var t = Math.tan(fovUse / 2), tanH = t * aspect;
    var hx = view.sizeX / 2, hy = view.sizeY / 2, hz = view.sizeZ / 2;
    var mm = mul(rotX(6 * RAD), rotZ(0));
    var need = 0, k = 0.94;   // use 94% of the half frame
    for (var i = 0; i < 8; i++) {
      var cx = (i & 1 ? 1 : -1) * hx, cy = (i & 2 ? 1 : -1) * hy, cz = (i & 4 ? 1 : -1) * hz;
      var x = mm[0] * cx + mm[4] * cy + mm[8] * cz;
      var y = mm[1] * cx + mm[5] * cy + mm[9] * cz;
      var z = mm[2] * cx + mm[6] * cy + mm[10] * cz;
      need = Math.max(need, Math.abs(x) / (tanH * k) - y, Math.abs(z) / (t * k) - y);
    }
    return Math.max(need, view.rad);
  }

  function draw() {
    var w = canvas.width, h = canvas.height;
    if (!w || !h) return;
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!view || !gl) return;
    var aspect = w / h;
    var tanH = Math.tan(FOV / 2) * aspect;
    var fovUse = tanH < Math.tan(FOV / 2) ? 2 * Math.atan(tanH) : FOV;
    var distFit = fitDist(view, aspect, fovUse) * S.dist;
    if (view.perPart && S.explode > 0.001) {
      var big = fitDist({ sizeX: view.ex[0], sizeY: view.ex[1], sizeZ: view.ex[2], rad: view.rad }, aspect, fovUse) * S.dist;
      distFit += (big - distFit) * S.explode;
    }
    var meta = META[view.key] || {};
    var hasSock = !!meta.socket;
    var sockFrame = hasSock ? clamp((meta.flat || 24) * 0.50, 20, 26) : 46;  // mm visible vertically
    var distSock = (sockFrame / 2) / Math.tan(fovUse / 2);
    var dist = distFit * (1 - S.look) + distSock * S.look;
    var near = Math.max(dist * 0.05, dist - view.rad * 2.4);
    var far = dist + view.rad * 3.4;
    var proj = perspective(fovUse, aspect, near, far);
    var mm = mul(rotX(S.el * RAD), rotZ(S.az * RAD));
    var lz = -0.5 * view.sizeZ * S.look;
    var tx = mm[8] * lz, ty = mm[9] * lz, tz = mm[10] * lz;
    var eye = [tx, ty - dist, tz];
    var vm = lookAt(eye, [tx, ty, tz], [0, 0, 1]);

    gl.useProgram(prog);
    gl.uniformMatrix4fv(U.uProj, false, proj);
    gl.uniformMatrix4fv(U.uView, false, vm);
    gl.uniformMatrix4fv(U.uModel, false, mm);
    gl.uniform3fv(U.uEye, new Float32Array(eye));
    gl.uniform1f(U.uFill, 0.12 + 0.30 * clamp(-S.el / 70, 0, 1) + 0.10 * S.look);

    var e = S.explode;
    for (var i = 0; i < view.parts.length; i++) {
      var p = view.parts[i];
      var sc = p.off ? 1 : (i === 0 ? 1 : (i === 1 ? 1 + 0.15 * e : 1 + 0.34 * e));
      gl.uniform1f(U.uScale, sc);
      gl.uniform3f(U.uOff, p.off ? p.off[0] * e : 0, p.off ? p.off[1] * e : 0, p.off ? p.off[2] * e : 0);
      gl.uniform3fv(U.uColor, new Float32Array(p.color));
      gl.bindBuffer(gl.ARRAY_BUFFER, p.pos);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, p.nrm);
      gl.vertexAttribPointer(1, 3, gl.BYTE, true, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, p.idx);
      gl.drawElements(gl.TRIANGLES, p.count, gl.UNSIGNED_SHORT, 0);
    }
  }

  function loop() {
    running = false;
    var moving = false;

    if (!S.drag) {
      if (Math.abs(S.velAz) > 0.015 || Math.abs(S.velEl) > 0.015) {
        S.az += S.velAz; S.el = clamp(S.el + S.velEl, -84, 84);
        S.taz = S.az; S.tel = S.el;
        S.velAz *= 0.93; S.velEl *= 0.90;
        moving = true;
      }
      var k = 0.20;
      if (Math.abs(S.taz - S.az) > 0.02) { S.az += (S.taz - S.az) * k; moving = true; } else S.az = S.taz;
      if (Math.abs(S.tel - S.el) > 0.02) { S.el += (S.tel - S.el) * k; moving = true; } else S.el = S.tel;
      if (Math.abs(S.tdist - S.dist) > 0.0015) { S.dist += (S.tdist - S.dist) * k; moving = true; } else S.dist = S.tdist;
    }
    if (Math.abs(S.texplode - S.explode) > 0.002) { S.explode += (S.texplode - S.explode) * 0.16; moving = true; } else S.explode = S.texplode;
    if (Math.abs(S.tlook - S.look) > 0.002) { S.look += (S.tlook - S.look) * 0.18; moving = true; } else S.look = S.tlook;

    draw();
    if (moving || S.drag) kick();
  }

  function resize() {
    var r = canvas.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; kick(); }
  }

  /* ------------------------------------------------------------------ ui */
  var el = {
    counter: document.getElementById('counter'),
    tag: document.getElementById('tag'),
    sheetName: document.getElementById('sheetName'),
    rows: document.getElementById('rows'),
    hint: document.getElementById('hint'),
    load: document.getElementById('load'),
    loadTxt: document.getElementById('loadTxt'),
    dl: document.getElementById('dl'),
    dlSub: document.getElementById('dlSub'),
    dlPct: document.getElementById('dlPct'),
    tSocket: document.getElementById('tSocket'),
    tReset: document.getElementById('tReset'),
    tExplode: document.getElementById('tExplode'),
    sockNote: document.getElementById('sockNote')
  };

  function designInfo(d) { for (var i = 0; i < DESIGNS.length; i++) if (DESIGNS[i][0] === d) return DESIGNS[i]; return DESIGNS[0]; }
  function useInfo(u) { for (var i = 0; i < USES.length; i++) if (USES[i][0] === u) return USES[i]; return USES[0]; }
  function modelKey(d, u) { return d + '__' + u; }
  function modelIndex(d, u) { return ALL_KEYS.indexOf(d + '__' + u); }

  function label(d, u) {
    var di = designInfo(d), ui = useInfo(u);
    var n = d === FIDGET_D ? FIDGET_US.indexOf(u) + 1 : USES.findIndex(function (x) { return x[0] === u; }) + 1;
    return { code: di[1] + '-' + (n < 10 ? '0' : '') + n, text: di[3] + ' / ' + ui[2] };
  }

  function fmt(v, n) { return (v === null || v === undefined) ? '—' : Number(v).toFixed(n === undefined ? 1 : n); }

  function rowsFor(m) {
    if (!m) return '';
    var isKey = m.use !== 'palm_decor_75mm' && m.use !== 'decor_75mm';
    var ext = m.ext || [0, 0, 0];
    var r = [
      ['본체 지름', 'Ø' + fmt(m.R * 2, 1) + '<small>sphere</small>'],
      m.keys
        ? ['스위치', m.keys + '개<small>Cherry MX · 버튼마다 1개</small>']
        : m.round
        ? ['아래 버튼', 'Ø' + fmt(m.flat, 1) + '<small>스위치 끼우는 곳</small>']
        : ['바닥면', 'Ø' + fmt(m.flat, 1) + (isKey ? '<small>소켓 중심</small>' : '<small>평평한 받침</small>')],
      ['버튼 Ø', fmt(m.btnTop, 1) + ' / ' + fmt(m.btnSide, 1) + '<small>상단 / 측면</small>'],
      ['버튼 돌출', fmt(m.prot, 1)],
      ['안테나', 'Ø' + fmt(m.rod, 2) + '<small>구슬 Ø' + fmt(m.bead, 1) + '</small>'],
      ['전체 크기', fmt(ext[0], 1) + ' × ' + fmt(ext[1], 1) + ' × ' + fmt(ext[2], 1)]
    ];
    if (isKey && m.socket && m.socket.type === 'cross') r.push(['소켓', 'MX 십자<small>' + fmt(m.socket.cross, 2) + '×' + fmt(m.socket.cross_w, 2) + ' · 깊이 ' + fmt(m.socket.cross_depth, 2) + '</small>']);
    else if (isKey && m.socket) r.push(['소켓', 'Cherry MX+<small>Ø' + fmt(m.socket.bore_dia, 2) + ' · 깊이 ' + fmt(m.socket.bore_depth, 2) + '</small>']);
    else r.push(['소켓', '없음<small>장식·전시용</small>']);
    return r.map(function (x) { return '<dt>' + x[0] + '</dt><dd>' + x[1] + '</dd>'; }).join('');
  }

  function syncMeta(force) {
    var key = modelKey(S.design, S.use), m = META[key];
    if (!m) return;
    if (!force && key !== curKey) return;
    var lb = label(S.design, S.use);
    el.tag.textContent = lb.code + ' · ' + lb.text;
    el.sheetName.textContent = lb.code + ' · ' + lb.text;
    el.counter.textContent = ('0' + (modelIndex(S.design, S.use) + 1)).slice(-2) + ' / ' + ('0' + ALL_KEYS.length).slice(-2);
    if (force || !el.rows.innerHTML) el.rows.innerHTML = rowsFor(m);
    el.dlSub.textContent = 'full.stl · ' + (m.tri ? m.tri.toLocaleString('en-US') : '—') + ' tri · mm';
  }

  function setTabs() {
    [].forEach.call(document.querySelectorAll('.seg-b'), function (b) {
      b.setAttribute('aria-selected', b.dataset.design === S.design ? 'true' : 'false');
    });
    [].forEach.call(document.querySelectorAll('.chip'), function (b) {
      b.setAttribute('aria-selected', b.dataset.use === S.use ? 'true' : 'false');
      b.hidden = (S.design === FIDGET_D) !== isFidgetUse(b.dataset.use);
    });
  }

  function updateSockNote() {
    var on = (S.socket && (S.tlook > 0.5 || S.look > 0.5));
    var m = META[curKey] || {};
    if (!on) { el.sockNote.hidden = true; return; }
    el.sockNote.hidden = false;
    el.sockNote.textContent = (m.socket && m.socket.type === 'cross')
      ? 'MX CROSS ' + fmt(m.socket.cross, 2) + '×' + fmt(m.socket.cross_w, 2) + ' · D' + fmt(m.socket.cross_depth, 2)
      : m.socket
      ? 'MX+ Ø' + fmt(m.socket.bore_dia, 2) + ' · D' + fmt(m.socket.bore_depth, 2)
      : 'FLAT BASE Ø' + fmt(m.flat, 1);
  }

  function showLoad(on, txt) {
    el.load.hidden = !on;
    if (txt) el.loadTxt.textContent = txt;
  }

  function hintOnce() {
    if (S.touched) return;
    S.touched = true;
    el.hint.classList.add('off');
  }
  var hintTimer = null;
  function hintSay(txt, ms) {
    clearTimeout(hintTimer);
    el.hint.textContent = txt;
    el.hint.classList.remove('off');
    hintTimer = setTimeout(function () { el.hint.classList.add('off'); }, ms || 2600);
  }

  /* ------------------------------------------------------------------ select */
  function select(design, use, opts) {
    use = normUse(design, use);
    var key = modelKey(design, use);
    S.design = design; S.use = use;
    setTabs();
    saveChoice();
    if (key === curKey && view) { syncMeta(true); return; }
    curKey = key;
    syncMeta(true);
    updateSockNote();
    showLoad(true, 'MODEL LOADING');
    ensureModel(key).then(function () {
      if (modelKey(S.design, S.use) !== key) return;   // a later tap won the race
      var v = getView(key);
      if (!v) { el.loadTxt.textContent = '데이터를 못 불러왔어요'; return; }
      view = v;
      showLoad(false);
      S.dist = S.tdist = 1;
      if (opts && opts.keepView === false) { S.az = S.taz = 0; S.el = S.tel = 6; }
      kick();
      prefetch(key + '');
    }).catch(function () {
      showLoad(true, 'LOAD FAILED');
      el.loadTxt.textContent = '데이터를 못 불러왔어요';
    });
  }

  function prefetch(key) {
    if (STLS[key] || DLPROM[key]) return;
    setTimeout(function () { ensureSTL(key).catch(function () { }); }, 900);
  }

  /* ------------------------------------------------------------------ download */
  function buildSTL(e) {
    var V = new Float32Array(b64buf(e.v).buffer, 0, e.vert * 3);
    var F = e.w ? new Uint32Array(b64buf(e.i).buffer, 0, e.tri * 3) : new Uint16Array(b64buf(e.i).buffer, 0, e.tri * 3);
    var buf = new ArrayBuffer(84 + e.tri * 50);
    var dv = new DataView(buf);
    var head = 'binary STL - keronball 3D viewer (mm)';
    for (var i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i));
    dv.setUint32(80, e.tri, true);
    var o = 84;
    for (var t = 0; t < e.tri; t++) {
      var a = F[t * 3] * 3, b = F[t * 3 + 1] * 3, c = F[t * 3 + 2] * 3;
      var ax = V[a], ay = V[a + 1], az = V[a + 2];
      var bx = V[b], by = V[b + 1], bz = V[b + 2];
      var cx = V[c], cy = V[c + 1], cz = V[c + 2];
      var ux = bx - ax, uy = by - ay, uz = bz - az;
      var vx = cx - ax, vy = cy - ay, vz = cz - az;
      var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      var nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      dv.setFloat32(o, nx / nl, true); dv.setFloat32(o + 4, ny / nl, true); dv.setFloat32(o + 8, nz / nl, true);
      dv.setFloat32(o + 12, ax, true); dv.setFloat32(o + 16, ay, true); dv.setFloat32(o + 20, az, true);
      dv.setFloat32(o + 24, bx, true); dv.setFloat32(o + 28, by, true); dv.setFloat32(o + 32, bz, true);
      dv.setFloat32(o + 36, cx, true); dv.setFloat32(o + 40, cy, true); dv.setFloat32(o + 44, cz, true);
      dv.setUint16(o + 48, 0, true);
      o += 50;
    }
    return new Blob([buf], { type: 'model/stl' });
  }

  function saveSTL(e) {
    var blob = buildSTL(e);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = e.name || 'keronball_full.stl';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 40000);
  }

  el.dl.addEventListener('click', function () {
    var key = curKey;
    if (STLS[key]) { saveSTL(STLS[key]); el.dlPct.textContent = ''; return el.dl.classList.add('done'); }
    if (el.dl.classList.contains('busy')) return;
    el.dl.classList.add('busy');
    el.dlPct.textContent = '준비 중';
    ensureSTL(key).then(function (e) {
      el.dl.classList.remove('busy');
      el.dlPct.textContent = '';
      if (e) { saveSTL(e); el.dl.classList.add('done'); }
      else el.dlPct.textContent = '실패';
    }).catch(function () {
      el.dl.classList.remove('busy');
      el.dlPct.textContent = '실패';
    });
  });

  /* ------------------------------------------------------------------ controls */
  el.tSocket.addEventListener('click', function () {
    S.socket = !S.socket;
    el.tSocket.setAttribute('aria-pressed', S.socket ? 'true' : 'false');
    S.velEl = 0; S.velAz = 0; S.taz = S.az;
    if (S.socket) {
      S.tel = -76; S.tdist = 1; S.tlook = 1;
      var m = META[curKey];
      if (m && !m.socket) hintSay('이 모델은 소켓이 없어요 · 바닥은 평평한 받침', 2800);
    } else {
      S.tel = 6; S.tdist = 1; S.tlook = 0;
    }
    updateSockNote();
    kick();
    hintOnce();
  });

  el.tReset.addEventListener('click', function () {
    S.socket = false; el.tSocket.setAttribute('aria-pressed', 'false');
    S.taz = 0; S.tel = 6; S.tdist = 1; S.tlook = 0; S.velAz = 0; S.velEl = 0;
    updateSockNote();
    kick(); hintOnce();
  });

  el.tExplode.addEventListener('click', function () {
    S.texplode = S.texplode > 0.5 ? 0 : 1;
    el.tExplode.setAttribute('aria-pressed', S.texplode > 0.5 ? 'true' : 'false');
    /* per-part explode: turn to a high three-quarter view so the inside is not hidden behind the front key */
    if (view && view.perPart) {
      if (S.texplode > 0.5) { S.taz = 38; S.tel = 24; } else { S.taz = 0; S.tel = 6; }
      S.velAz = 0; S.velEl = 0;
    }
    kick(); hintOnce();
  });

  /* ------------------------------------------------------------------ pointer */
  var ptrs = {}, np = 0, pinch0 = 0, dist0 = 1, moved = 0, lastTap = 0, px = 0, py = 0;

  function pcount() { return Object.keys(ptrs).length; }
  function pdist() {
    var ids = Object.keys(ptrs); if (ids.length < 2) return 0;
    var a = ptrs[ids[0]], b = ptrs[ids[1]];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  canvas.addEventListener('pointerdown', function (e) {
    if (canvas.setPointerCapture) { try { canvas.setPointerCapture(e.pointerId); } catch (x) { } }
    ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    np = pcount();
    S.drag = true;
    if (np === 1) { moved = 0; px = e.clientX; py = e.clientY; S.velAz = 0; S.velEl = 0; }
    else { pinch0 = pdist(); dist0 = S.dist; }
    kick();
  });

  canvas.addEventListener('pointermove', function (e) {
    var p = ptrs[e.pointerId];
    if (!p) return;
    var dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (np >= 2) {
      var d = pdist();
      if (pinch0 > 0 && d > 0) { S.dist = clamp(dist0 * pinch0 / d, 0.58, 2.4); S.tdist = S.dist; }
      kick();
      return;
    }
    moved += Math.abs(dx) + Math.abs(dy);
    S.az += dx * 0.62;
    S.el = clamp(S.el + dy * 0.5, -84, 84);
    S.taz = S.az; S.tel = S.el;
    S.velAz = S.velAz * 0.72 + (dx * 0.62) * 0.28;
    S.velEl = S.velEl * 0.72 + (dy * 0.5) * 0.28;
    if (moved > 6) hintOnce();
    kick();
  });

  function endPtr(e) {
    if (!ptrs[e.pointerId]) return;
    delete ptrs[e.pointerId];
    np = pcount();
    if (np >= 2) { pinch0 = pdist(); return; }
    if (np === 1) { var k = Object.keys(ptrs)[0]; px = ptrs[k].x; py = ptrs[k].y; pinch0 = 0; return; }
    S.drag = false;
    var now = Date.now();
    if (moved < 8) {
      if (now - lastTap < 320) { resetView(); lastTap = 0; S.velAz = S.velEl = 0; }
      else lastTap = now;
    }
    if (Math.abs(S.velAz) < 0.02) S.velAz = 0;
    if (Math.abs(S.velEl) < 0.02) S.velEl = 0;
    kick();
  }
  canvas.addEventListener('pointerup', endPtr);
  canvas.addEventListener('pointercancel', endPtr);
  canvas.addEventListener('pointerleave', function (e) { if (ptrs[e.pointerId] && np === 1) endPtr(e); });

  function resetView() {
    S.socket = false; el.tSocket.setAttribute('aria-pressed', 'false');
    S.taz = 0; S.tel = 6; S.tdist = 1; S.tlook = 0;
    updateSockNote();
    kick();
  }

  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    S.tdist = clamp(S.tdist * Math.exp(e.deltaY * 0.0013), 0.58, 2.4);
    kick(); hintOnce();
  }, { passive: false });

  canvas.addEventListener('dblclick', function (e) { e.preventDefault(); resetView(); });

  /* ------------------------------------------------------------------ boot */
  var started = false;

  function saveChoice() {
    try { localStorage.setItem('kb.choice', JSON.stringify({ d: S.design, u: S.use })); } catch (x) { }
  }
  function loadChoice() {
    try {
      var v = JSON.parse(localStorage.getItem('kb.choice') || 'null');
      if (v && v.u) { S.design = FIDGET_D; S.use = normUse(FIDGET_D, v.u); }
    } catch (x) { }
  }

  function boot() {
    started = true;
    try { initGL(); } catch (err) {
      showLoad(true); el.loadTxt.textContent = 'WebGL 오류 · ' + err.message;
      return;
    }
    loadChoice();
    setTabs();
    resize();
    if (window.ResizeObserver) new ResizeObserver(function () { resize(); }).observe(stage);
    window.addEventListener('resize', resize);
    setTimeout(hintOnce, 7000);
    select(S.design, S.use, { keepView: false });
    kick();
  }

  [].forEach.call(document.querySelectorAll('.seg-b'), function (b) {
    b.addEventListener('click', function () { select(b.dataset.design, S.use, { keepView: true }); });
  });
  [].forEach.call(document.querySelectorAll('.chip'), function (b) {
    b.addEventListener('click', function () { select(S.design, b.dataset.use, { keepView: true }); });
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
