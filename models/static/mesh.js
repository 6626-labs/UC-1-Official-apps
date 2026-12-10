// Model Library: reads STL and 3MF files and measures and checks them. This
// is pure logic with no page in it, so it can be tested on its own. Every
// length it returns is in millimetres.
(function (root) {
  'use strict';

  var M = {};

  // Length units a 3MF file may declare, in millimetres per unit.
  var UNITS = {
    micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000
  };

  // Printer beds the Check tab offers, in millimetres.
  M.BEDS = [
    { id: 'mk4', name: 'Prusa MK4', x: 250, y: 210, z: 220 },
    { id: 'ender3', name: 'Creality Ender 3', x: 220, y: 220, z: 250 },
    { id: 'a1', name: 'Bambu Lab A1', x: 256, y: 256, z: 256 }
  ];

  function bad(msg) {
    return new Error(msg || 'This file is not a valid STL or 3MF file.');
  }

  // --- STL --------------------------------------------------------------

  // parseSTL reads binary or ASCII STL. Binary is recognised by its exact
  // length, because many ASCII-looking headers start with "solid" too.
  M.parseSTL = function (buf) {
    var n = buf.byteLength;
    if (n >= 84) {
      var count = new DataView(buf).getUint32(80, true);
      if (count > 0 && n === 84 + 50 * count) {
        return { positions: binarySTL(buf, count), format: 'STL, binary' };
      }
    }
    var text = new TextDecoder('utf-8').decode(buf);
    if (!/^\s*solid/i.test(text.slice(0, 256)) || text.indexOf('facet') < 0) {
      throw bad('This file is not a valid STL file.');
    }
    return { positions: asciiSTL(text), format: 'STL, ASCII' };
  };

  function binarySTL(buf, count) {
    var dv = new DataView(buf);
    var out = new Float32Array(count * 9);
    for (var t = 0; t < count; t++) {
      var o = 84 + t * 50 + 12; // skip the stored normal
      for (var k = 0; k < 9; k++) out[t * 9 + k] = dv.getFloat32(o + k * 4, true);
    }
    return out;
  }

  function asciiSTL(text) {
    var re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
    var vals = [];
    var m;
    while ((m = re.exec(text))) {
      vals.push(+m[1], +m[2], +m[3]);
    }
    if (vals.length === 0 || vals.length % 9 !== 0 || vals.some(isNaN)) {
      throw bad('This STL file has no complete triangles.');
    }
    return Float32Array.from(vals);
  }

  // --- ZIP and 3MF ------------------------------------------------------

  function inflateRaw(data) {
    if (typeof DecompressionStream === 'undefined') {
      return Promise.reject(new Error('This browser cannot open 3MF files. Use a current Chrome, Edge, Firefox or Safari.'));
    }
    var stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }

  // readZipEntry returns the bytes of one file inside a ZIP, or null when it
  // is not there. It reads the central directory, as ZIP tools do.
  M.readZipEntry = function (buf, name) {
    var dv = new DataView(buf);
    var n = buf.byteLength;
    var eocd = -1;
    for (var i = n - 22; i >= Math.max(0, n - 22 - 65535); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return Promise.reject(bad('This 3MF file is damaged: no index was found.'));
    var count = dv.getUint16(eocd + 10, true);
    var cd = dv.getUint32(eocd + 16, true);
    if (count === 0xffff || cd === 0xffffffff) {
      return Promise.reject(new Error('This 3MF file is too large to open here.'));
    }
    var p = cd;
    for (var k = 0; k < count; k++) {
      if (p + 46 > n || dv.getUint32(p, true) !== 0x02014b50) {
        return Promise.reject(bad('This 3MF file is damaged: the index is wrong.'));
      }
      var method = dv.getUint16(p + 10, true);
      var csize = dv.getUint32(p + 20, true);
      var nlen = dv.getUint16(p + 28, true);
      var elen = dv.getUint16(p + 30, true);
      var clen = dv.getUint16(p + 32, true);
      var loc = dv.getUint32(p + 42, true);
      var fname = new TextDecoder('utf-8').decode(new Uint8Array(buf, p + 46, nlen));
      p += 46 + nlen + elen + clen;
      if (fname !== name) continue;
      if (dv.getUint32(loc, true) !== 0x04034b50) {
        return Promise.reject(bad('This 3MF file is damaged: a part is wrong.'));
      }
      var start = loc + 30 + dv.getUint16(loc + 26, true) + dv.getUint16(loc + 28, true);
      var data = new Uint8Array(buf, start, csize);
      if (method === 0) return Promise.resolve(data);
      if (method === 8) return inflateRaw(data);
      return Promise.reject(new Error('This 3MF file uses a compression this app does not read.'));
    }
    return Promise.resolve(null);
  };

  // 3MF transforms are 12 numbers in row-vector form (points times matrix).
  // Matrices here are 4x4 row-major arrays of 16 numbers.
  function identity() { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }

  function fromTransform(s) {
    if (!s) return identity();
    var v = s.trim().split(/\s+/).map(Number);
    if (v.length !== 12 || v.some(isNaN)) return identity();
    return [v[0], v[1], v[2], 0, v[3], v[4], v[5], 0, v[6], v[7], v[8], 0, v[9], v[10], v[11], 1];
  }

  function mul(a, b) {
    var c = new Array(16);
    for (var i = 0; i < 4; i++) {
      for (var j = 0; j < 4; j++) {
        var s = 0;
        for (var k = 0; k < 4; k++) s += a[i * 4 + k] * b[k * 4 + j];
        c[i * 4 + j] = s;
      }
    }
    return c;
  }

  function apply(m, x, y, z) {
    return [
      x * m[0] + y * m[4] + z * m[8] + m[12],
      x * m[1] + y * m[5] + z * m[9] + m[13],
      x * m[2] + y * m[6] + z * m[10] + m[14]
    ];
  }

  // attrs reads the attributes of one XML tag. Namespace prefixes are dropped.
  function attrs(s) {
    var out = {};
    var re = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
    var m;
    while ((m = re.exec(s))) out[m[1].replace(/^.*:/, '')] = m[2];
    return out;
  }

  // scan3MF walks the model XML once, without a full XML parser: 3MF files are
  // machine-written, and this keeps large models light on memory. It returns
  // the unit, the objects (flat vertex and triangle lists) and build items.
  function scan3MF(text) {
    var unit = null, objects = {}, items = [], cur = null, inMesh = false, inBuild = false;
    var re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s[^<>]*?)?)(\/?)>/g;
    var m;
    while ((m = re.exec(text))) {
      var closing = m[1] === '/';
      var name = m[2].replace(/^.*:/, '');
      var selfClosing = m[4] === '/';
      if (closing) {
        if (name === 'object' && cur) { objects[cur.id] = cur; cur = null; inMesh = false; }
        else if (name === 'mesh') inMesh = false;
        else if (name === 'build') inBuild = false;
        continue;
      }
      var a = attrs(m[3]);
      switch (name) {
        case 'model':
          unit = (a.unit || 'millimeter').toLowerCase();
          break;
        case 'object':
          cur = { id: a.id, verts: [], tris: [], comps: [] };
          if (selfClosing) { objects[cur.id] = cur; cur = null; }
          break;
        case 'mesh':
          if (cur && !selfClosing) inMesh = true;
          break;
        case 'vertex':
          if (cur && inMesh) cur.verts.push(+a.x, +a.y, +a.z);
          break;
        case 'triangle':
          if (cur && inMesh) cur.tris.push(+a.v1, +a.v2, +a.v3);
          break;
        case 'component':
          if (cur) cur.comps.push({ id: a.objectid, m: fromTransform(a.transform) });
          break;
        case 'build':
          inBuild = !selfClosing;
          break;
        case 'item':
          if (inBuild) items.push({ id: a.objectid, m: fromTransform(a.transform) });
          break;
      }
    }
    return { unit: unit, objects: objects, items: items };
  }

  // parse3MF reads the model part of a 3MF file. Build items are placed with
  // their transforms; components are followed a few levels deep. Units are
  // converted to millimetres.
  M.parse3MF = function (buf) {
    return M.readZipEntry(buf, '3D/3dmodel.model').then(function (bytes) {
      if (!bytes) throw bad('This 3MF file has no model in it.');
      var text = new TextDecoder('utf-8').decode(bytes);
      var doc = scan3MF(text);
      if (!doc.unit && Object.keys(doc.objects).length === 0) {
        throw bad('The model inside this 3MF file is damaged.');
      }
      var unitName = doc.unit || 'millimeter';
      var scale = UNITS[unitName] || 1;
      var placed = doc.items.length ? doc.items : Object.keys(doc.objects).map(function (id) {
        return { id: id, m: identity() };
      });
      var out = [];
      placed.forEach(function (p) { emit(doc.objects, p.id, p.m, 0, out); });
      var total = 0;
      out.forEach(function (c) { total += c.length; });
      if (total === 0) throw bad('This 3MF file has no triangles in it.');
      var positions = new Float32Array(total);
      var pt = 0;
      out.forEach(function (chunk) { positions.set(chunk, pt); pt += chunk.length; });
      for (var q = 0; q < positions.length; q++) positions[q] *= scale;
      return {
        positions: positions,
        format: '3MF',
        unitName: unitName,
        unitsFromFile: !!UNITS[unitName]
      };
    });
  };

  function emit(objects, id, m, depth, out) {
    var obj = objects[id];
    if (!obj || depth > 4) return;
    if (obj.tris.length) {
      var nv = obj.verts.length / 3;
      var verts = new Float64Array(nv * 3);
      for (var v = 0; v < nv; v++) {
        var p = apply(m, obj.verts[v * 3], obj.verts[v * 3 + 1], obj.verts[v * 3 + 2]);
        verts[v * 3] = p[0]; verts[v * 3 + 1] = p[1]; verts[v * 3 + 2] = p[2];
      }
      var nt = obj.tris.length / 3;
      var chunk = new Float32Array(nt * 9);
      var c = 0;
      for (var t = 0; t < nt; t++) {
        var ia = obj.tris[t * 3], ib = obj.tris[t * 3 + 1], ic = obj.tris[t * 3 + 2];
        if (ia >= nv || ib >= nv || ic >= nv) continue;
        for (var k = 0; k < 3; k++) {
          chunk[c++] = verts[ia * 3 + k];
        }
        for (k = 0; k < 3; k++) chunk[c++] = verts[ib * 3 + k];
        for (k = 0; k < 3; k++) chunk[c++] = verts[ic * 3 + k];
      }
      out.push(chunk.subarray(0, c));
    }
    obj.comps.forEach(function (cp) {
      emit(objects, cp.id, mul(cp.m, m), depth + 1, out);
    });
  }

  // parse reads either format from its bytes and returns a promise of
  // { positions, format, unitsFromFile, unitName }.
  M.parse = function (buf, kind) {
    if (kind === '3mf') return M.parse3MF(buf);
    try {
      var r = M.parseSTL(buf);
      return Promise.resolve({ positions: r.positions, format: r.format, unitsFromFile: false, unitName: null });
    } catch (e) {
      return Promise.reject(e);
    }
  };

  // --- analysis ---------------------------------------------------------

  var KEY = 67108864; // 2^26: edge counts are packed as forward * KEY + backward

  // analyse measures a mesh: size, volume, area and the checks that matter
  // before printing. Vertices are welded by position to 0.001 mm.
  M.analyse = function (positions) {
    var T = positions.length / 9;
    var ids = new Map();
    var verts = 0;
    var tri = new Uint32Array(T * 3);
    var min = [Infinity, Infinity, Infinity];
    var max = [-Infinity, -Infinity, -Infinity];
    var volume = 0;
    var area = 0;
    var degenerate = 0;

    for (var t = 0; t < T; t++) {
      var p = t * 9;
      for (var k = 0; k < 3; k++) {
        var x = positions[p + k * 3], y = positions[p + k * 3 + 1], z = positions[p + k * 3 + 2];
        for (var a = 0; a < 3; a++) {
          var val = a === 0 ? x : a === 1 ? y : z;
          if (val < min[a]) min[a] = val;
          if (val > max[a]) max[a] = val;
        }
        var key = Math.round(x * 1000) + ',' + Math.round(y * 1000) + ',' + Math.round(z * 1000);
        var id = ids.get(key);
        if (id === undefined) { id = verts++; ids.set(key, id); }
        tri[t * 3 + k] = id;
      }
      var ux = positions[p + 3] - positions[p], uy = positions[p + 4] - positions[p + 1], uz = positions[p + 5] - positions[p + 2];
      var vx = positions[p + 6] - positions[p], vy = positions[p + 7] - positions[p + 1], vz = positions[p + 8] - positions[p + 2];
      var cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      var ta = Math.sqrt(cx * cx + cy * cy + cz * cz) / 2;
      area += ta;
      if (ta < 1e-9) degenerate++;
      // Signed volume of the tetrahedron to the origin.
      volume += (positions[p] * (positions[p + 4] * positions[p + 8] - positions[p + 5] * positions[p + 7]) -
                 positions[p + 1] * (positions[p + 3] * positions[p + 8] - positions[p + 5] * positions[p + 6]) +
                 positions[p + 2] * (positions[p + 3] * positions[p + 7] - positions[p + 4] * positions[p + 6])) / 6;
    }

    // Edges: each closed, consistently oriented edge is used once in each
    // direction. Count the uses of each undirected edge.
    var edges = new Map();
    for (var e = 0; e < T; e++) {
      for (var s = 0; s < 3; s++) {
        var ia = tri[e * 3 + s], ib = tri[e * 3 + ((s + 1) % 3)];
        if (ia === ib) continue;
        var lo = Math.min(ia, ib), hi = Math.max(ia, ib);
        var ek = lo * verts + hi;
        var cur = edges.get(ek) || 0;
        var f = Math.floor(cur / KEY), b = cur % KEY;
        if (ia < ib) f++; else b++;
        edges.set(ek, f * KEY + b);
      }
    }
    var open = 0, nonManifold = 0, inconsistent = 0;
    edges.forEach(function (v) {
      var f = Math.floor(v / KEY), b = v % KEY;
      var total = f + b;
      if (total === 1) open++;
      else if (total > 2) nonManifold++;
      else if (f === 2 || b === 2) inconsistent++;
    });

    var size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    return {
      triangles: T,
      vertices: verts,
      min: min,
      max: max,
      size: size,
      volume: Math.abs(volume),
      signedVolume: volume,
      area: area,
      degenerate: degenerate,
      openEdges: open,
      nonManifoldEdges: nonManifold,
      inconsistentEdges: inconsistent
    };
  };

  // fits reports whether a size fits a bed, the model turned flat or not.
  M.fits = function (size, bed) {
    var x = size[0], y = size[1], z = size[2];
    var flat = (x <= bed.x && y <= bed.y) || (x <= bed.y && y <= bed.x);
    return { ok: flat && z <= bed.z };
  };

  function f1(n) { return n.toFixed(1); }

  // checks builds the list the Check tab shows. Each item has a status:
  // good, warn or bad.
  M.checks = function (stats, parsed, bed) {
    var list = [];
    var fit = M.fits(stats.size, bed);
    list.push({
      id: 'fit',
      status: fit.ok ? 'good' : 'bad',
      title: fit.ok ? 'Fits the ' + bed.name + ' bed' : 'Too big for the ' + bed.name + ' bed',
      detail: 'Uses ' + f1(stats.size[0]) + ' × ' + f1(stats.size[1]) + ' × ' + f1(stats.size[2]) +
        ' mm of ' + bed.x + ' × ' + bed.y + ' × ' + bed.z + ' mm'
    });
    var closed = stats.openEdges === 0 && stats.nonManifoldEdges === 0;
    list.push({
      id: 'watertight',
      status: closed ? 'good' : 'bad',
      title: closed ? 'Watertight' : 'Not watertight',
      detail: closed ? 'No open or non-manifold edges' :
        stats.openEdges + ' open edge' + (stats.openEdges === 1 ? '' : 's') + ', ' +
        stats.nonManifoldEdges + ' non-manifold edge' + (stats.nonManifoldEdges === 1 ? '' : 's')
    });
    var inward = stats.inconsistentEdges === 0 && stats.signedVolume < 0;
    var direction = stats.inconsistentEdges === 0 && !inward;
    list.push({
      id: 'direction',
      status: direction ? 'good' : 'bad',
      title: inward ? 'Faces point inward' : direction ? 'Faces point outward' : 'Faces point in mixed directions',
      detail: direction ? 'Every face has the same orientation' :
        inward ? 'The whole surface is inside out. Flip the normals in your CAD program' :
        stats.inconsistentEdges + ' edge' + (stats.inconsistentEdges === 1 ? '' : 's') + ' where neighbouring faces disagree'
    });
    if (stats.degenerate > 0) {
      list.push({
        id: 'degenerate',
        status: 'warn',
        title: stats.degenerate + ' degenerate triangle' + (stats.degenerate === 1 ? '' : 's'),
        detail: 'Zero-area faces. A slicer may warn about them'
      });
    }
    list.push({
      id: 'units',
      status: parsed.unitsFromFile ? 'good' : 'warn',
      title: parsed.unitsFromFile ? 'Units from the file' : 'No units in file',
      detail: parsed.unitsFromFile ? 'Declared as ' + parsed.unitName + ', shown in mm' :
        'Assumed mm. Check the size before you print'
    });
    return list;
  };

  // report writes the plain text report exported from the viewer.
  M.report = function (name, parsed, stats, checks, measures, bed) {
    var lines = [];
    lines.push('Model Library report');
    lines.push('====================');
    lines.push('File: ' + name);
    lines.push('Format: ' + parsed.format);
    lines.push('Units: mm' + (parsed.unitsFromFile ? ' (from file)' : ' (assumed)'));
    lines.push('');
    lines.push('Size');
    lines.push('  Width (X):  ' + f1(stats.size[0]) + ' mm');
    lines.push('  Depth (Y):  ' + f1(stats.size[1]) + ' mm');
    lines.push('  Height (Z): ' + f1(stats.size[2]) + ' mm');
    lines.push('');
    lines.push('Material use');
    lines.push('  Volume:       ' + (stats.volume / 1000).toFixed(2) + ' cm³');
    lines.push('  Surface area: ' + (stats.area / 100).toFixed(1) + ' cm²');
    lines.push('');
    lines.push('Mesh');
    lines.push('  Triangles: ' + stats.triangles);
    lines.push('  Vertices:  ' + stats.vertices);
    lines.push('');
    lines.push('Checks (bed: ' + bed.name + ', ' + bed.x + ' × ' + bed.y + ' × ' + bed.z + ' mm)');
    checks.forEach(function (c) {
      lines.push('  [' + c.status.toUpperCase() + '] ' + c.title + ' — ' + c.detail);
    });
    if (measures && measures.length) {
      lines.push('');
      lines.push('Measurements');
      measures.forEach(function (m, i) {
        lines.push('  ' + (i + 1) + '. ' + m.distance.toFixed(2) + ' mm (X ' + m.d[0].toFixed(2) +
          ', Y ' + m.d[1].toFixed(2) + ', Z ' + m.d[2].toFixed(2) + ')');
      });
    }
    lines.push('');
    lines.push('Checked on this computer. Measurements are approximate to 0.01 mm.');
    return lines.join('\n') + '\n';
  };

  // rayHit finds the nearest triangle a ray (origin o, unit direction d) hits.
  // It returns { t, point } or null. Möller–Trumbore, over every triangle.
  M.rayHit = function (positions, o, d) {
    var best = null;
    var bestT = Infinity;
    var T = positions.length / 9;
    for (var t = 0; t < T; t++) {
      var p = t * 9;
      var e1x = positions[p + 3] - positions[p], e1y = positions[p + 4] - positions[p + 1], e1z = positions[p + 5] - positions[p + 2];
      var e2x = positions[p + 6] - positions[p], e2y = positions[p + 7] - positions[p + 1], e2z = positions[p + 8] - positions[p + 2];
      var px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
      var det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) continue;
      var inv = 1 / det;
      var tx = o[0] - positions[p], ty = o[1] - positions[p + 1], tz = o[2] - positions[p + 2];
      var u = (tx * px + ty * py + tz * pz) * inv;
      if (u < 0 || u > 1) continue;
      var qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      var v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      var dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (dist > 1e-9 && dist < bestT) {
        bestT = dist;
        best = [o[0] + d[0] * dist, o[1] + d[1] * dist, o[2] + d[2] * dist];
      }
    }
    return best ? { t: bestT, point: best } : null;
  };

  M.UNITS = UNITS;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = M;
  } else {
    root.UC1Mesh = M;
  }
})(typeof window !== 'undefined' ? window : globalThis);
