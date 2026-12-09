// Photos: the browser does the work the device must not do. It reads the
// capture date and camera from the file's header, makes a small preview,
// and sends the file in parts that the device confirms one by one.
// Without this script the pages still browse; importing needs it.
(function () {
  'use strict';

  var PART = 4 << 20;          // 4 MB, below the platform's 8 MB limit
  var THUMB_MAX = 256 << 10;   // a preview never costs more than this
  var HEADER = 128 << 10;      // only the start of a file is read for details
  var MEDIA = /\.(jpe?g|png|gif|webp|heic|heif|mov|mp4|m4v|webm)$/i;

  var running = false;
  var stopRequested = false;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function main() {
    return document.querySelector('.uc-main') || document.body;
  }

  function fmtBytes(n) {
    if (n < 1e3) return n + ' bytes';
    if (n < 1e6) return (n / 1e3).toFixed(1) + ' kB';
    if (n < 1e9) return (n / 1e6).toFixed(1) + ' MB';
    return (n / 1e9).toFixed(1) + ' GB';
  }

  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  function isMedia(f) {
    return /^(image|video)\//.test(f.type) || MEDIA.test(f.name);
  }

  // --- details from the file header ----------------------------------------

  function readExif(buf) {
    var out = { taken: '', camera: '' };
    try {
      var v = new DataView(buf);
      if (v.getUint16(0) !== 0xffd8) return out;
      var p = 2;
      while (p + 4 <= buf.byteLength && v.getUint8(p) === 0xff) {
        var marker = v.getUint8(p + 1);
        if (marker === 0xda) break;
        var size = v.getUint16(p + 2);
        if (marker === 0xe1 && p + 10 <= buf.byteLength &&
            v.getUint32(p + 4) === 0x45786966 && v.getUint16(p + 8) === 0) {
          parseTiff(v, p + 10, out);
          break;
        }
        p += 2 + size;
      }
    } catch (e) {
      // A damaged header is not an error: the file date is used instead.
    }
    return out;
  }

  function parseTiff(v, base, out) {
    var le = v.getUint16(base) === 0x4949;
    if (v.getUint16(base + 2, le) !== 42) return;
    var ifd0 = base + v.getUint32(base + 4, le);
    var exifPtr = 0;
    var make = '', model = '';
    walk(v, base, ifd0, le, function (tag, type, count, valAt) {
      if (tag === 0x010f) make = ascii(v, base, type, count, valAt, le);
      else if (tag === 0x0110) model = ascii(v, base, type, count, valAt, le);
      else if (tag === 0x8769) exifPtr = base + v.getUint32(valAt, le);
    });
    if (exifPtr) {
      walk(v, base, exifPtr, le, function (tag, type, count, valAt) {
        if (tag === 0x9003) {
          var s = ascii(v, base, type, count, valAt, le);
          var m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
          if (m) out.taken = m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + (m[6] ? ':' + m[6] : '');
        }
      });
    }
    model = model.replace(/\s+$/, '');
    make = make.replace(/\s+$/, '');
    if (model && make && model.toLowerCase().indexOf(make.toLowerCase()) !== 0) out.camera = make + ' ' + model;
    else out.camera = model || make;
  }

  function walk(v, base, ifd, le, fn) {
    var n = v.getUint16(ifd, le);
    for (var i = 0; i < n; i++) {
      var e = ifd + 2 + i * 12;
      fn(v.getUint16(e, le), v.getUint16(e + 2, le), v.getUint32(e + 4, le), e + 8);
    }
  }

  function ascii(v, base, type, count, valAt, le) {
    if (type !== 2 || count < 1 || count > 200) return '';
    var at = count <= 4 ? valAt : base + v.getUint32(valAt, le);
    var s = '';
    for (var i = 0; i < count; i++) {
      var c = v.getUint8(at + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  function localStamp(ms) {
    var d = new Date(ms), z = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) +
      'T' + z(d.getHours()) + ':' + z(d.getMinutes());
  }

  function details(file) {
    return file.slice(0, HEADER).arrayBuffer().then(function (buf) {
      var ex = readExif(buf);
      return { taken: ex.taken || localStamp(file.lastModified), camera: ex.camera || '' };
    }, function () {
      return { taken: localStamp(file.lastModified), camera: '' };
    });
  }

  // --- preview ---------------------------------------------------------------

  function preview(file) {
    if (!/^image\//.test(file.type) && !/\.(jpe?g|png|gif|webp)$/i.test(file.name)) return Promise.resolve(null);
    if (!window.createImageBitmap) return Promise.resolve(null);
    return createImageBitmap(file).then(function (bmp) {
      var s = Math.min(1, 320 / Math.max(bmp.width, bmp.height));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * s));
      c.height = Math.max(1, Math.round(bmp.height * s));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      if (bmp.close) bmp.close();
      return encode(c, 0.8).then(function (b) {
        return b && b.size > THUMB_MAX ? encode(c, 0.55) : b;
      }).then(function (b) {
        return b && b.size <= THUMB_MAX ? b : null;
      });
    }, function () { return null; });
  }

  function encode(c, q) {
    return new Promise(function (resolve) { c.toBlob(resolve, 'image/jpeg', q); });
  }

  // --- the device conversation -------------------------------------------------

  function call(method, url, body, type) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) {
      opts.body = body;
      if (type) opts.headers['Content-Type'] = type;
    }
    return fetch(url, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        return { status: res.status, ok: res.ok, body: j };
      });
    });
  }

  function sendPart(id, offset, blob) {
    return fetch('api/uploads/' + id + '?offset=' + offset, {
      method: 'PUT', body: blob, headers: { 'Content-Type': 'application/octet-stream' }
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        return { status: res.status, ok: res.ok, body: j };
      });
    });
  }

  function retry(fn, tries) {
    return fn().catch(function (err) {
      if (tries <= 1) throw err;
      return new Promise(function (r) { setTimeout(r, 1500); })
        .then(function () { return retry(fn, tries - 1); });
    });
  }

  // uploadOne sends one file, from its confirmed place, and returns a result:
  // {kind: 'added'|'duplicate'|'refused'|'full', message}.
  function uploadOne(file, meta, thumb, resume, progress) {
    var start = resume ? Promise.resolve({ status: 201, body: resume })
      : call('POST', 'api/uploads', JSON.stringify({
          name: file.name, size: file.size, taken: meta.taken, camera: meta.camera
        }), 'application/json');
    return start.then(function (s) {
      if (!s.ok) {
        return { kind: s.status === 507 ? 'full' : 'refused', message: s.body.error || 'The file could not be started.' };
      }
      var id = s.body.id, offset = s.body.offset || 0;
      var sending = Promise.resolve();
      function next() {
        if (offset >= file.size) return Promise.resolve();
        if (stopRequested) return Promise.reject(new Error('stopped'));
        var blob = file.slice(offset, Math.min(file.size, offset + PART));
        return blob.arrayBuffer().then(function (buf) {
          return retry(function () { return sendPart(id, offset, buf); }, 3);
        }).then(function (r) {
          if (r.status === 409 && typeof r.body.offset === 'number') {
            offset = r.body.offset;
          } else if (r.ok) {
            offset = r.body.offset;
          } else {
            throw new Error(r.body.error || 'A part could not be sent.');
          }
          progress(offset);
          return next();
        });
      }
      return sending.then(next).then(function () {
        if (!thumb) return null;
        return thumb.arrayBuffer().then(function (buf) {
          return fetch('api/uploads/' + id + '/thumb', {
            method: 'PUT', body: buf, headers: { 'Content-Type': 'image/jpeg' }
          });
        });
      }).then(function () {
        return call('POST', 'api/uploads/' + id + '/finish');
      }).then(function (f) {
        if (f.ok && f.body.duplicate) return { kind: 'duplicate' };
        if (f.ok) return { kind: 'added' };
        if (f.status === 415) return { kind: 'refused', message: f.body.error };
        throw new Error(f.body.error || 'The file could not be finished.');
      });
    });
  }

  // --- panels ----------------------------------------------------------------

  function panel() {
    var s = el('section', 'card p-panel');
    main().insertBefore(s, main().firstChild);
    return s;
  }

  function stopButton(section) {
    var b = el('button', 'quiet', 'Stop adding');
    b.type = 'button';
    b.addEventListener('click', function () { stopRequested = true; b.disabled = true; });
    var a = el('div', 'actions');
    a.appendChild(b);
    section.appendChild(a);
    return b;
  }

  function spaceDialog(need, fits, free, onAdd) {
    var scrim = el('div', 'p-scrim');
    var box = el('div', 'p-dialog');
    box.appendChild(el('h2', null, 'Not enough space'));
    box.appendChild(el('p', 'small', (need.length === 1 ? 'This photo' : 'These ' + need.length + ' photos') +
      ' need ' + fmtBytes(need.total) + '. This UC-1 has ' + fmtBytes(free) + ' free, keeping 1 GB spare.'));
    box.appendChild(el('p', 'small', fits.length
      ? 'The first ' + plural(fits.length, 'photo', 'photos') + ' will fit. The rest stay in the folder you chose.'
      : 'None of them fit. Free up space or choose fewer.'));
    var row = el('div', 'actions');
    if (fits.length) {
      var yes = el('button', null, 'Add ' + fits.length + ' that fit');
      yes.type = 'button';
      yes.addEventListener('click', function () { scrim.remove(); onAdd(fits); });
      row.appendChild(yes);
    }
    var no = el('button', 'quiet', fits.length ? 'Choose fewer' : 'Cancel');
    no.type = 'button';
    no.addEventListener('click', function () { scrim.remove(); });
    row.appendChild(no);
    box.appendChild(row);
    scrim.appendChild(box);
    document.body.appendChild(scrim);
  }

  // --- the import ------------------------------------------------------------

  function importFiles(list) {
    if (running) {
      notice('Wait for the current import to finish.');
      return;
    }
    var media = list.filter(isMedia);
    var skipped = list.length - media.length;
    if (!media.length) {
      notice('No photos or videos in that choice.');
      return;
    }
    call('GET', 'api/status').then(function (s) {
      var total = media.reduce(function (n, f) { return n + f.size; }, 0);
      if (!s.ok) {
        notice(s.body.error || 'The device could not report its space.');
        return;
      }
      if (total <= s.body.free) {
        run(media, skipped);
        return;
      }
      var acc = 0, fits = [];
      media.forEach(function (f) {
        if (acc + f.size <= s.body.free) { fits.push(f); acc += f.size; }
      });
      fits.total = acc;
      media.total = total;
      spaceDialog(media, fits, s.body.free, function (chosen) { run(chosen, skipped); });
    }, function () { notice('The device could not be reached. Try again.'); });
  }

  function run(files, skipped) {
    running = true;
    stopRequested = false;
    window.addEventListener('beforeunload', warnLeave);
    var section = panel();
    section.appendChild(el('h2', null, 'Adding ' + plural(files.length, 'photo', 'photos')));
    var line = el('p', 'muted small', 'Starting…');
    section.appendChild(line);
    var bar = el('div', 'p-bar');
    var fill = el('i');
    bar.appendChild(fill);
    bar.style.margin = '10px 0 14px';
    section.appendChild(bar);
    var sums = el('div', 'p-summary');
    section.appendChild(sums);
    var stop = stopButton(section);

    var totalBytes = files.reduce(function (n, f) { return n + f.size; }, 0);
    var doneBytes = 0, added = 0, dupes = 0, refused = [], i = 0;

    call('GET', 'api/uploads').then(function (r) {
      var waiting = (r.body && r.body.uploads) || [];
      function resumeFor(f) {
        for (var k = 0; k < waiting.length; k++) {
          if (waiting[k].name === f.name && waiting[k].size === f.size) {
            var u = waiting.splice(k, 1)[0];
            return u;
          }
        }
        return null;
      }
      function step() {
        if (stopRequested || i >= files.length) return finish();
        var file = files[i++];
        var resume = resumeFor(file);
        line.textContent = (i) + ' of ' + files.length + ' · ' + file.name;
        var before = doneBytes;
        return Promise.all([details(file), preview(file)]).then(function (pair) {
          return uploadOne(file, pair[0], pair[1], resume, function (off) {
            doneBytes = before + off;
            fill.style.width = (totalBytes ? Math.round(100 * (before + off) / totalBytes) : 100) + '%';
          });
        }).then(function (res) {
          doneBytes = before + file.size;
          fill.style.width = (totalBytes ? Math.round(100 * doneBytes / totalBytes) : 100) + '%';
          if (res.kind === 'added') added++;
          else if (res.kind === 'duplicate') dupes++;
          else if (res.kind === 'full') { refused.push(file.name + ': ' + res.message); stopRequested = true; }
          else refused.push(file.name + ': ' + res.message);
          return step();
        }, function (err) {
          if (err && err.message === 'stopped') return finish(true);
          refused.push(file.name + ': ' + (err && err.message ? err.message : 'could not be sent'));
          return step();
        });
      }
      function finish(stopped) {
        running = false;
        window.removeEventListener('beforeunload', warnLeave);
        stop.disabled = true;
        stop.remove();
        var head = stopped || stopRequested ? 'Stopped. ' : 'Done. ';
        line.textContent = head + plural(added, 'photo', 'photos') + ' added' +
          (dupes ? ', ' + dupes + ' already in your library' : '') + '.';
        fill.style.width = '100%';
        if (skipped) sums.appendChild(el('p', 'p-sum', skipped + ' files were not photos or videos and were skipped.'));
        refused.forEach(function (m) { sums.appendChild(el('p', 'p-sum', m)); });
        if (stopped || stopRequested) sums.appendChild(el('p', 'p-sum', 'The file in progress stays unfinished and can be resumed by choosing it again.'));
        var reload = el('button', null, 'Show photos');
        reload.type = 'button';
        reload.addEventListener('click', function () { location.reload(); });
        var a = el('div', 'actions');
        a.appendChild(reload);
        section.appendChild(a);
      }
      return step();
    }).catch(function () {
      running = false;
      window.removeEventListener('beforeunload', warnLeave);
      line.textContent = 'The import could not start. Try again.';
    });
  }

  function warnLeave(e) {
    e.preventDefault();
    e.returnValue = 'Closing this page stops the import.';
    return e.returnValue;
  }

  function notice(text) {
    var n = document.querySelector('[data-notice]');
    if (n) n.textContent = text;
    else main().insertBefore(el('p', 'p-notice', text), main().firstChild);
  }

  // Unfinished uploads from last time, shown until chosen again or discarded.
  function showUnfinished() {
    call('GET', 'api/uploads').then(function (r) {
      var list = (r.body && r.body.uploads) || [];
      if (!list.length) return;
      var bytes = list.reduce(function (n, u) { return n + u.offset; }, 0);
      var section = panel();
      var text = el('p', 'p-sum');
      text.appendChild(el('b', null, plural(list.length, 'photo was', 'photos were') + ' not finished last time'));
      text.appendChild(document.createTextNode(' (' + fmtBytes(bytes) + '). Choose the same files again to continue where it stopped.'));
      section.appendChild(text);
      var row = el('div', 'actions');
      var choose = el('button', 'quiet', 'Choose files');
      choose.type = 'button';
      choose.addEventListener('click', function () { pick(false); });
      var discard = el('button', 'quiet', 'Discard');
      discard.type = 'button';
      discard.addEventListener('click', function () {
        Promise.all(list.map(function (u) { return fetch('api/uploads/' + u.id, { method: 'DELETE' }); }))
          .then(function () { section.remove(); });
      });
      row.appendChild(choose);
      row.appendChild(discard);
      section.appendChild(row);
    });
  }

  // --- choosing files and folders -----------------------------------------------

  function pick(folder) {
    var input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    if (folder) input.setAttribute('webkitdirectory', '');
    input.addEventListener('change', function () {
      var files = Array.prototype.slice.call(input.files || []);
      if (files.length) importFiles(files);
    });
    input.click();
  }

  // Dropped folders are read through their entries, one level at a time.
  function readEntries(entry, out) {
    if (entry.isFile) {
      return new Promise(function (res) {
        entry.file(function (f) { out.push(f); res(); }, function () { res(); });
      });
    }
    if (!entry.isDirectory) return Promise.resolve();
    var reader = entry.createReader();
    return new Promise(function (res) {
      var all = [];
      (function more() {
        reader.readEntries(function (batch) {
          if (!batch.length) {
            res(Promise.all(all.map(function (e) { return readEntries(e, out); })));
            return;
          }
          all = all.concat(batch);
          more();
        }, function () { res(); });
      })();
    });
  }

  function onDrop(e) {
    e.preventDefault();
    if (running) { notice('Wait for the current import to finish.'); return; }
    var items = e.dataTransfer && e.dataTransfer.items;
    var out = [];
    if (items && items.length && items[0].webkitGetAsEntry) {
      var entries = [];
      for (var i = 0; i < items.length; i++) {
        var en = items[i].webkitGetAsEntry();
        if (en) entries.push(en);
      }
      Promise.all(entries.map(function (en) { return readEntries(en, out); })).then(function () {
        if (out.length) importFiles(out);
      });
      return;
    }
    var files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) importFiles(Array.prototype.slice.call(files));
  }

  function init() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-import]'), function (b) {
      b.addEventListener('click', function () { pick(b.getAttribute('data-import') === 'folder'); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('form[data-confirm]'), function (f) {
      f.addEventListener('submit', function (e) {
        if (!window.confirm(f.getAttribute('data-confirm'))) e.preventDefault();
      });
    });
    document.addEventListener('dragover', function (e) {
      if (e.dataTransfer && e.dataTransfer.types && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0) e.preventDefault();
    });
    document.addEventListener('drop', onDrop);
    // Only on pages that can import: the panel is not for the viewer or export.
    if (document.querySelector('[data-import]')) showUnfinished();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
