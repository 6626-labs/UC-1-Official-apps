// Model Library pages. The browser does the work the device must not do: it
// reads each model, measures and checks it, draws its preview, and sends the
// file in parts that the device confirms one by one. The library page
// imports; the viewer page shows one model and checks it. Without this
// script the pages still list and open models, but cannot import or view.
(function () {
  'use strict';

  var M = window.UC1Mesh;
  var R = window.UC1Render;
  var PART = 4 << 20;          // 4 MB, below the platform's 8 MB limit
  var THUMB_PX = 256;          // preview size
  var FOVY = 35 * Math.PI / 180;
  var LIGHT = [0.35, -0.5, 0.8];

  // --- shared helpers ---------------------------------------------------

  function fmtBytes(n) {
    if (n < 1e3) return n + ' bytes';
    if (n < 1e6) return (n / 1e3).toFixed(1) + ' kB';
    if (n < 1e9) return (n / 1e6).toFixed(1) + ' MB';
    return (n / 1e9).toFixed(1) + ' GB';
  }

  function baseName(name) {
    return name.replace(/\.(stl|3mf)$/i, '');
  }

  function kindOf(name) {
    var ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    return ext === 'stl' ? 'stl' : ext === '3mf' ? '3mf' : '';
  }

  // readError turns a failed response into the message the server wrote.
  function readError(res) {
    return res.json().then(function (j) { return j.error || 'The file could not be imported.'; },
      function () { return 'The file could not be imported.'; });
  }

  // Camera: the model is turned about its centre, Z up, and framed to fit.
  function fitCamera(stats) {
    var c = [
      (stats.min[0] + stats.max[0]) / 2,
      (stats.min[1] + stats.max[1]) / 2,
      (stats.min[2] + stats.max[2]) / 2
    ];
    var r = Math.sqrt(stats.size[0] * stats.size[0] + stats.size[1] * stats.size[1] + stats.size[2] * stats.size[2]) / 2 || 1;
    return { center: c, radius: r, dist: r / Math.sin(FOVY / 2) * 1.05 };
  }

  function viewProj(cam, yaw, pitch, dist, w, h) {
    var cp = Math.cos(pitch);
    var eye = [
      cam.center[0] + dist * cp * Math.cos(yaw),
      cam.center[1] + dist * cp * Math.sin(yaw),
      cam.center[2] + dist * Math.sin(pitch)
    ];
    var V = R.lookAt(eye, cam.center, [0, 0, 1]);
    var P = R.perspective(FOVY, w / h, dist * 0.01, dist * 10);
    return R.multiply(P, V);
  }

  // --- importing (library page) ----------------------------------------

  // thumbnail draws the model to a small JPEG, or resolves null when the
  // browser cannot draw it.
  function thumbnail(positions, stats) {
    var canvas = document.createElement('canvas');
    var renderer = R.create(canvas);
    if (!renderer) return Promise.resolve(null);
    renderer.setMesh(positions);
    renderer.setTheme(R.themeColor(document.body, '--surface-2', [0.95, 0.95, 0.97]),
      R.themeColor(document.body, '--muted', [0.4, 0.4, 0.45]));
    var cam = fitCamera(stats);
    var vp = viewProj(cam, -0.6, 0.35, cam.dist, THUMB_PX, THUMB_PX);
    renderer.draw(vp, LIGHT, [0.73, 0.77, 0.84], false, THUMB_PX, THUMB_PX);
    var out = new Promise(function (resolve) {
      canvas.toBlob(function (b) { resolve(b); }, 'image/jpeg', 0.85);
    });
    return out.then(function (b) {
      renderer.dispose();
      return b;
    });
  }

  // importOne reads, checks and stores one model. It resolves with the
  // result the server gave, or rejects with a message for the person.
  function importOne(file, folder, status) {
    var kind = kindOf(file.name);
    if (!kind) return Promise.reject(new Error(file.name + ' is not an STL or 3MF file.'));
    var parsed, stats, thumbBlob;
    status('Reading ' + file.name + '…');
    return file.arrayBuffer().then(function (buf) {
      return M.parse(buf, kind);
    }).then(function (p) {
      parsed = p;
      stats = M.analyse(p.positions);
      status('Making a preview of ' + file.name + '…');
      return thumbnail(p.positions, stats);
    }).then(function (blob) {
      thumbBlob = blob;
      return startOrResume(file, kind, folder);
    }).then(function (u) {
      return sendParts(file, u, status).then(function () { return u; });
    }).then(function (u) {
      var info = {
        format: parsed.format,
        triangles: stats.triangles,
        vertices: stats.vertices,
        size: stats.size,
        volume: stats.volume,
        area: stats.area,
        unitsFromFile: parsed.unitsFromFile
      };
      return fetch('api/uploads/' + u.id + '/info', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(info)
      }).then(function (res) {
        if (!res.ok) return readError(res).then(function (m) { throw new Error(m); });
        if (!thumbBlob) return u;
        return fetch('api/uploads/' + u.id + '/thumb', {
          method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: thumbBlob
        }).then(function () { return u; });
      });
    }).then(function (u) {
      status('Saving ' + file.name + '…');
      return fetch('api/uploads/' + u.id + '/finish', { method: 'POST' }).then(function (res) {
        if (!res.ok) return readError(res).then(function (m) { throw new Error(m); });
        return res.json();
      });
    });
  }

  // startOrResume begins an import, or picks up an unfinished one with the
  // same name and size, so an interrupted import continues where it stopped.
  function startOrResume(file, kind, folder) {
    return fetch('api/uploads').then(function (res) {
      return res.ok ? res.json() : { uploads: [] };
    }).then(function (list) {
      var prev = (list.uploads || []).filter(function (u) {
        return u.name === file.name && u.size === file.size;
      })[0];
      if (prev) return prev;
      return fetch('api/uploads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, size: file.size, folder: folder || '' })
      }).then(function (res) {
        if (!res.ok) return readError(res).then(function (m) { throw new Error(m); });
        return res.json();
      });
    });
  }

  // sendParts sends the file in parts from the place the device confirms.
  function sendParts(file, u, status) {
    var offset = u.offset || 0;
    function next() {
      if (offset >= file.size) return Promise.resolve();
      var end = Math.min(offset + PART, file.size);
      status('Sending ' + file.name + ' · ' + fmtBytes(end) + ' of ' + fmtBytes(file.size));
      return fetch('api/uploads/' + u.id + '?offset=' + offset, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file.slice(offset, end)
      }).then(function (res) {
        if (res.status === 409) {
          return res.json().then(function (j) { offset = j.offset; return next(); });
        }
        if (!res.ok) return readError(res).then(function (m) { throw new Error(m); });
        return res.json().then(function (j) { offset = j.offset; return next(); });
      });
    }
    return next();
  }

  function library() {
    var notice = document.querySelector('[data-notice]');
    var busy = false;

    function say(text) {
      if (notice) notice.textContent = text;
    }

    function importFiles(files, folder) {
      if (busy) return;
      var list = Array.prototype.slice.call(files);
      if (!list.length) return;
      busy = true;
      var done = 0, failed = [];
      list.reduce(function (chain, file, i) {
        return chain.then(function () {
          return importOne(file, folder, function (text) {
            say((i + 1) + ' of ' + list.length + ': ' + text);
          }).then(function (res) {
            if (res.duplicate) failed.push(file.name + ' is already in your library.');
            else done++;
          }, function (err) {
            failed.push(err.message || (file.name + ' could not be imported.'));
          });
        });
      }, Promise.resolve()).then(function () {
        busy = false;
        if (failed.length && !done) {
          say(failed.join(' '));
          return;
        }
        if (failed.length) {
          say(done + ' imported. ' + failed.join(' '));
          return;
        }
        window.location.reload();
      });
    }

    // Import buttons open a file picker. The folder is the one being shown.
    var picker = document.createElement('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.accept = '.stl,.3mf';
    picker.hidden = true;
    document.body.appendChild(picker);
    picker.addEventListener('change', function () {
      var folder = picker.getAttribute('data-folder') || '';
      importFiles(picker.files, folder);
      picker.value = '';
    });
    document.querySelectorAll('[data-import]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        picker.setAttribute('data-folder', btn.getAttribute('data-import') || '');
        picker.click();
      });
    });

    // Dropping files anywhere on the library imports them.
    document.addEventListener('dragover', function (e) {
      if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0) e.preventDefault();
    });
    document.addEventListener('drop', function (e) {
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      var folder = new URLSearchParams(window.location.search).get('folder') || '';
      importFiles(e.dataTransfer.files, folder);
    });

    // Destructive forms ask first.
    document.querySelectorAll('form[data-confirm]').forEach(function (f) {
      f.addEventListener('submit', function (e) {
        if (!window.confirm(f.getAttribute('data-confirm'))) e.preventDefault();
      });
    });

    // Say when an earlier import was interrupted.
    fetch('api/uploads').then(function (res) {
      return res.ok ? res.json() : { uploads: [] };
    }).then(function (j) {
      if (j.uploads && j.uploads.length && !busy) {
        say('An earlier import did not finish: ' + j.uploads[0].name + '. Choose the file again to finish it.');
      }
    });
  }

  // --- viewer -----------------------------------------------------------

  function viewer(page) {
    var id = page.getAttribute('data-id');
    var name = page.getAttribute('data-name') || 'model';
    var canvas = document.getElementById('view');
    var stage = document.getElementById('stage');
    var overlay = document.getElementById('overlay');
    var saved = document.getElementById('saved');
    var fail = document.getElementById('fail');
    var hint = document.getElementById('hint');
    var checksEl = document.getElementById('checks');
    var bedSel = document.getElementById('bed');
    var measuresEl = document.getElementById('measures');
    var lastEl = document.getElementById('last');
    var lastAxes = document.getElementById('last-axes');
    var renderer = R.create(canvas);

    var state = {
      parsed: null, stats: null, cam: null, positions: null,
      yaw: -0.6, pitch: 0.35, dist: 1, wire: false, measure: false,
      pending: null, measures: [], vp: null, invVP: null, w: 1, h: 1
    };

    if (!renderer) {
      fail.textContent = 'This browser cannot show 3D models. Use a current Chrome, Edge, Firefox or Safari.';
      fail.hidden = false;
      saved.textContent = 'Not checked';
      return;
    }

    function setSaved(text) { saved.textContent = text; }

    function bed() {
      var id = bedSel.value;
      for (var i = 0; i < M.BEDS.length; i++) if (M.BEDS[i].id === id) return M.BEDS[i];
      return M.BEDS[0];
    }

    function renderChecks() {
      checksEl.textContent = '';
      M.checks(state.stats, state.parsed, bed()).forEach(function (c) {
        var li = document.createElement('li');
        li.className = 'm-check';
        var dot = document.createElement('span');
        dot.className = 'm-dot ' + c.status;
        var text = document.createElement('div');
        var t = document.createElement('b');
        t.textContent = c.title;
        var d = document.createElement('small');
        d.textContent = c.detail;
        text.appendChild(t);
        text.appendChild(d);
        li.appendChild(dot);
        li.appendChild(text);
        checksEl.appendChild(li);
      });
    }

    function fillInfo() {
      var s = state.stats;
      document.getElementById('i-size').textContent = s.size[0].toFixed(1) + ' × ' + s.size[1].toFixed(1) + ' × ' + s.size[2].toFixed(1) + ' mm';
      document.getElementById('i-volume').textContent = (s.volume / 1000).toFixed(2) + ' cm³';
      document.getElementById('i-area').textContent = (s.area / 100).toFixed(1) + ' cm²';
      document.getElementById('i-tri').textContent = s.triangles;
      document.getElementById('i-vert').textContent = s.vertices;
      document.getElementById('i-format').textContent = state.parsed.format;
      document.getElementById('i-units').textContent = state.parsed.unitsFromFile ? 'mm (from file)' : 'mm (assumed)';
      document.getElementById('st-size').textContent = s.size[0].toFixed(1) + ' × ' + s.size[1].toFixed(1) + ' × ' + s.size[2].toFixed(1) + ' mm';
      document.getElementById('st-format').textContent = state.parsed.format;
    }

    function measureBody(m) {
      return m.distance.toFixed(2) + ' mm (X ' + m.d[0].toFixed(2) + ', Y ' + m.d[1].toFixed(2) + ', Z ' + m.d[2].toFixed(2) + ')';
    }

    function measureText(m, i) {
      return (i + 1) + '. ' + measureBody(m);
    }

    function renderMeasures() {
      measuresEl.textContent = '';
      state.measures.forEach(function (m, i) {
        var li = document.createElement('li');
        li.textContent = measureBody(m);
        measuresEl.appendChild(li);
      });
      var last = state.measures[state.measures.length - 1];
      lastEl.textContent = last ? last.distance.toFixed(2) + ' mm' : '—';
      lastAxes.textContent = last ? last.d.map(function (v) { return v.toFixed(2); }).join(' · ') : '—';
      drawOverlay();
    }

    function resize() {
      var r = stage.getBoundingClientRect();
      state.w = Math.max(1, Math.round(r.width));
      state.h = Math.max(1, Math.round(r.height));
      overlay.setAttribute('width', state.w);
      overlay.setAttribute('height', state.h);
      overlay.setAttribute('viewBox', '0 0 ' + state.w + ' ' + state.h);
    }

    function draw() {
      if (!state.stats) return;
      var dpr = window.devicePixelRatio || 1;
      var pw = Math.round(state.w * dpr), ph = Math.round(state.h * dpr);
      state.vp = viewProj(state.cam, state.yaw, state.pitch, state.dist, state.w, state.h);
      state.invVP = R.invert(state.vp);
      renderer.draw(state.vp, LIGHT, [0.73, 0.77, 0.84], state.wire, pw, ph);
      drawOverlay();
    }

    function drawOverlay() {
      overlay.textContent = '';
      if (!state.vp) return;
      var ns = 'http://www.w3.org/2000/svg';
      function mark(p, cls) {
        var s = R.project(state.vp, p, state.w, state.h);
        if (!s) return;
        var c = document.createElementNS(ns, 'circle');
        c.setAttribute('cx', s[0]);
        c.setAttribute('cy', s[1]);
        c.setAttribute('r', 4);
        c.setAttribute('class', cls);
        overlay.appendChild(c);
      }
      state.measures.forEach(function (m) {
        var a = R.project(state.vp, m.a, state.w, state.h);
        var b = R.project(state.vp, m.b, state.w, state.h);
        if (!a || !b) return;
        var l = document.createElementNS(ns, 'line');
        l.setAttribute('x1', a[0]); l.setAttribute('y1', a[1]);
        l.setAttribute('x2', b[0]); l.setAttribute('y2', b[1]);
        l.setAttribute('class', 'm-line');
        overlay.appendChild(l);
        mark(m.a, 'm-pt');
        mark(m.b, 'm-pt');
      });
      if (state.pending) mark(state.pending, 'm-pt m-pt-pending');
    }

    function setWire(on) {
      state.wire = on;
      document.querySelectorAll('[data-action="wire"]').forEach(function (b) {
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.classList.toggle('on', on);
      });
      draw();
    }

    function resetView() {
      state.yaw = -0.6;
      state.pitch = 0.35;
      state.dist = state.cam ? state.cam.dist : 1;
      draw();
    }

    function setTool(on) {
      state.measure = on;
      state.pending = null;
      document.querySelectorAll('[data-tool="measure"]').forEach(function (b) {
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      stage.classList.toggle('m-measuring', on);
      hint.textContent = on ? 'Click the first point on the model.' : 'Drag to turn. Scroll to zoom.';
      drawOverlay();
    }

    function showTab(name) {
      document.querySelectorAll('[data-tab]').forEach(function (a) {
        a.classList.toggle('on', a.getAttribute('data-tab') === name);
      });
      document.querySelectorAll('[data-panel]').forEach(function (s) {
        s.hidden = s.getAttribute('data-panel') !== name;
      });
    }

    // --- pointer: drag to turn, click to measure, wheel to zoom -----------

    var drag = null;
    canvas.addEventListener('pointerdown', function (e) {
      drag = { x: e.clientX, y: e.clientY, moved: 0 };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (!state.measure || drag.moved > 6) {
        state.yaw -= dx * 0.01;
        state.pitch = Math.max(-1.45, Math.min(1.45, state.pitch + dy * 0.01));
        draw();
      }
    });
    canvas.addEventListener('pointerup', function (e) {
      var wasClick = drag && drag.moved <= 6;
      drag = null;
      if (wasClick && state.measure) pick(e);
    });
    canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      if (!state.cam) return;
      state.dist = Math.max(state.cam.radius * 0.2, Math.min(state.cam.radius * 20, state.dist * Math.exp(e.deltaY * 0.001)));
      draw();
    }, { passive: false });

    function pick(e) {
      if (!state.invVP || !state.positions) return;
      var r = canvas.getBoundingClientRect();
      var x = e.clientX - r.left, y = e.clientY - r.top;
      var ray = R.ray(state.invVP, x, y, state.w, state.h);
      var hit = M.rayHit(state.positions, ray.o, ray.d);
      if (!hit) {
        hint.textContent = 'No surface there. Click on the model.';
        return;
      }
      if (!state.pending) {
        state.pending = hit.point;
        hint.textContent = 'Click the second point.';
        drawOverlay();
        return;
      }
      var a = state.pending, b = hit.point;
      var d = [Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), Math.abs(b[2] - a[2])];
      state.measures.push({ a: a, b: b, distance: Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]), d: d });
      state.pending = null;
      hint.textContent = 'Click the first point on the model.';
      renderMeasures();
    }

    // --- toolbar and rail -------------------------------------------------

    document.querySelectorAll('[data-action="wire"]').forEach(function (b) {
      b.addEventListener('click', function () { setWire(!state.wire); });
    });
    document.querySelectorAll('[data-action="reset"]').forEach(function (b) {
      b.addEventListener('click', resetView);
    });
    document.querySelectorAll('[data-tool="measure"]').forEach(function (b) {
      b.addEventListener('click', function () { setTool(!state.measure); });
    });
    document.querySelectorAll('[data-open-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        var tab = b.getAttribute('data-open-tab');
        showTab(tab);
        if (tab === 'measure') setTool(true);
      });
    });
    document.querySelectorAll('[data-tab]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        showTab(a.getAttribute('data-tab'));
      });
    });
    bedSel.addEventListener('change', function () {
      if (state.stats) renderChecks();
    });

    // Search commands: a filter over the commands that already exist.
    var cmdQ = document.getElementById('cmd-q');
    if (cmdQ) {
      cmdQ.addEventListener('input', function () {
        var needle = cmdQ.value.trim().toLowerCase();
        document.querySelectorAll('#cmd-list [data-run]').forEach(function (b) {
          b.hidden = needle !== '' && b.textContent.toLowerCase().indexOf(needle) < 0;
        });
      });
      document.querySelectorAll('#cmd-list [data-run]').forEach(function (b) {
        b.addEventListener('click', function () {
          var target = document.querySelector(b.getAttribute('data-run'));
          if (target) target.click();
        });
      });
    }

    document.getElementById('clear').addEventListener('click', function () {
      state.measures = [];
      state.pending = null;
      renderMeasures();
    });

    document.getElementById('copy').addEventListener('click', function () {
      var text = state.measures.map(function (m, i) { return measureText(m, i); }).join('\n');
      if (!text) return;
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); } catch (e) { /* the text is still on the page */ }
      document.body.removeChild(area);
      hint.textContent = 'Measurements copied.';
    });

    document.getElementById('export').addEventListener('click', function () {
      if (!state.stats) return;
      var text = M.report(name, state.parsed, state.stats, currentChecks(), state.measures, bed());
      var url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      var a = document.createElement('a');
      a.href = url;
      a.download = baseName(name) + '-report.txt';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    });

    function currentChecks() {
      return M.checks(state.stats, state.parsed, bed());
    }

    // --- load and check ---------------------------------------------------

    window.addEventListener('resize', function () { resize(); draw(); });

    function openModel() {
      var kind = page.getAttribute('data-kind').toLowerCase();
      return fetch('media/' + id).then(function (res) {
        if (!res.ok) throw new Error('The model could not be read from this UC-1.');
        return res.arrayBuffer();
      }).then(function (buf) {
        return M.parse(buf, kind);
      });
    }

    resize();
    setSaved('Checking…');
    openModel().then(function (parsed) {
      state.parsed = parsed;
      state.positions = parsed.positions;
      state.stats = M.analyse(parsed.positions);
      state.cam = fitCamera(state.stats);
      state.dist = state.cam.dist;
      renderer.setMesh(parsed.positions);
      renderer.setTheme(R.themeColor(document.body, '--surface-2', [0.95, 0.95, 0.97]),
        R.themeColor(document.body, '--muted', [0.4, 0.4, 0.45]));
      fillInfo();
      renderChecks();
      draw();
      setSaved('Checked');
    }).catch(function (err) {
      fail.textContent = err.message || 'This model could not be checked.';
      fail.hidden = false;
      setSaved('Not checked');
    });
  }

  // --- start -----------------------------------------------------------

  // The script is deferred, so the page is parsed by the time it runs; the
  // DOMContentLoaded listener covers a page still loading. start runs once.
  var started = false;
  function start() {
    if (started) return;
    started = true;
    var page = document.getElementById('model');
    if (page) viewer(page);
    else library();
  }
  document.addEventListener('DOMContentLoaded', start);
  if (document.readyState !== 'loading') start();
})();
