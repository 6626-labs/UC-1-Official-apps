// Model Library: the WebGL 2 view. It draws a triangle list with simple
// lighting, an optional wireframe, and gives back the matrices the page
// needs to find where a click lands on the model. Matrices are column-major
// arrays of 16 numbers, as WebGL expects.
(function (root) {
  'use strict';

  var R = {};

  // --- matrices -----------------------------------------------------------

  R.perspective = function (fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2);
    var nf = 1 / (near - far);
    return [
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0
    ];
  };

  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function norm(a) {
    var l = Math.sqrt(dot(a, a)) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  }

  R.lookAt = function (eye, center, up) {
    var z = norm(sub(eye, center));
    var x = norm(cross(up, z));
    var y = cross(z, x);
    return [
      x[0], y[0], z[0], 0,
      x[1], y[1], z[1], 0,
      x[2], y[2], z[2], 0,
      -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
    ];
  };

  R.multiply = function (a, b) {
    var out = new Array(16);
    for (var col = 0; col < 4; col++) {
      for (var row = 0; row < 4; row++) {
        var s = 0;
        for (var k = 0; k < 4; k++) s += a[k * 4 + row] * b[col * 4 + k];
        out[col * 4 + row] = s;
      }
    }
    return out;
  };

  // invert returns the inverse of a 4x4 matrix, or null when it has none.
  R.invert = function (m) {
    var inv = new Array(16);
    inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
    inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
    inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
    inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
    inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
    inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
    inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
    inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
    inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
    inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
    inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
    inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
    inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
    inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
    inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
    inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
    var det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
    if (det === 0 || !isFinite(det)) return null;
    det = 1 / det;
    for (var i = 0; i < 16; i++) inv[i] *= det;
    return inv;
  };

  // project maps a world point to window pixels (y down) with a VP matrix.
  R.project = function (vp, p, width, height) {
    var x = p[0] * vp[0] + p[1] * vp[4] + p[2] * vp[8] + vp[12];
    var y = p[0] * vp[1] + p[1] * vp[5] + p[2] * vp[9] + vp[13];
    var w = p[0] * vp[3] + p[1] * vp[7] + p[2] * vp[11] + vp[15];
    if (w <= 0) return null;
    return [(x / w * 0.5 + 0.5) * width, (1 - (y / w * 0.5 + 0.5)) * height];
  };

  // ray returns the world-space ray through a window pixel: origin and unit
  // direction, from the inverse of the VP matrix.
  R.ray = function (invVP, px, py, width, height) {
    var nx = (px / width) * 2 - 1;
    var ny = 1 - (py / height) * 2;
    var near = unproject(invVP, nx, ny, -1);
    var far = unproject(invVP, nx, ny, 1);
    var d = norm(sub(far, near));
    return { o: near, d: d };
  };

  function unproject(inv, x, y, z) {
    var px = inv[0] * x + inv[4] * y + inv[8] * z + inv[12];
    var py = inv[1] * x + inv[5] * y + inv[9] * z + inv[13];
    var pz = inv[2] * x + inv[6] * y + inv[10] * z + inv[14];
    var pw = inv[3] * x + inv[7] * y + inv[11] * z + inv[15];
    return [px / pw, py / pw, pz / pw];
  }

  // themeColor reads a colour token from the page's stylesheet. Only hex
  // values are read; anything else falls back to the given default.
  R.themeColor = function (el, name, fallback) {
    var v = getComputedStyle(el).getPropertyValue(name).trim();
    var m = /^#([0-9a-f]{6})$/i.exec(v);
    if (!m) return fallback;
    var n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };

  // --- drawing ------------------------------------------------------------

  var VS = '#version 300 es\n' +
    'in vec3 aPos;\n' +
    'uniform mat4 uVP;\n' +
    'out vec3 vPos;\n' +
    'out vec3 vBary;\n' +
    'void main() {\n' +
    '  vPos = aPos;\n' +
    '  int k = gl_VertexID % 3;\n' +
    '  vBary = vec3(k == 0 ? 1.0 : 0.0, k == 1 ? 1.0 : 0.0, k == 2 ? 1.0 : 0.0);\n' +
    '  gl_Position = uVP * vec4(aPos, 1.0);\n' +
    '}\n';

  var FS = '#version 300 es\n' +
    'precision highp float;\n' +
    'in vec3 vPos;\n' +
    'in vec3 vBary;\n' +
    'uniform vec3 uLight;\n' +
    'uniform vec3 uBase;\n' +
    'uniform vec3 uBg;\n' +
    'uniform vec3 uLine;\n' +
    'uniform float uWire;\n' +
    'out vec4 outColor;\n' +
    'void main() {\n' +
    '  vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos)));\n' +
    '  float lit = abs(dot(n, normalize(uLight)));\n' +
    '  vec3 col = uBase * (0.35 + 0.65 * lit);\n' +
    '  if (uWire > 0.5) {\n' +
    '    float e = min(vBary.x, min(vBary.y, vBary.z));\n' +
    '    float w = max(fwidth(e) * 1.5, 0.0001);\n' +
    '    float edge = 1.0 - smoothstep(0.0, w, e);\n' +
    '    col = mix(uBg, uLine, edge);\n' +
    '  }\n' +
    '  outColor = vec4(col, 1.0);\n' +
    '}\n';

  function compile(gl, type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(s) || 'shader failed');
    }
    return s;
  }

  // create sets up a renderer on a canvas. It returns null when the browser
  // has no WebGL 2, so the page can say so.
  R.create = function (canvas) {
    var gl = canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true, alpha: false });
    if (!gl) return null;
    var prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    var loc = {
      aPos: gl.getAttribLocation(prog, 'aPos'),
      uVP: gl.getUniformLocation(prog, 'uVP'),
      uLight: gl.getUniformLocation(prog, 'uLight'),
      uBase: gl.getUniformLocation(prog, 'uBase'),
      uBg: gl.getUniformLocation(prog, 'uBg'),
      uLine: gl.getUniformLocation(prog, 'uLine'),
      uWire: gl.getUniformLocation(prog, 'uWire')
    };
    var vao = gl.createVertexArray();
    var buf = gl.createBuffer();
    var count = 0;
    var bg = [0.95, 0.95, 0.97];
    var line = [0.2, 0.2, 0.25];
    gl.enable(gl.DEPTH_TEST);

    return {
      gl: gl,
      // setMesh uploads a triangle list (9 floats per triangle, in mm).
      setMesh: function (positions) {
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc.aPos);
        gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 0, 0);
        count = positions.length / 3;
      },
      // setTheme takes the page's background and line colours.
      setTheme: function (background, lineColour) {
        bg = background;
        line = lineColour;
      },
      // draw renders with a view-projection matrix. base is the model colour.
      draw: function (vp, light, base, wire, width, height) {
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        gl.viewport(0, 0, width, height);
        gl.clearColor(bg[0], bg[1], bg[2], 1);
        gl.clearDepth(1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        if (count === 0) return;
        gl.useProgram(prog);
        gl.bindVertexArray(vao);
        gl.uniformMatrix4fv(loc.uVP, false, new Float32Array(vp));
        gl.uniform3fv(loc.uLight, new Float32Array(light));
        gl.uniform3fv(loc.uBase, new Float32Array(base));
        gl.uniform3fv(loc.uBg, new Float32Array(bg));
        gl.uniform3fv(loc.uLine, new Float32Array(line));
        gl.uniform1f(loc.uWire, wire ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, count);
      },
      dispose: function () {
        gl.deleteBuffer(buf);
        gl.deleteVertexArray(vao);
        gl.deleteProgram(prog);
      }
    };
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = R;
  } else {
    root.UC1Render = R;
  }
})(typeof window !== 'undefined' ? window : globalThis);
