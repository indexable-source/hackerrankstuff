// ResQLink local zero-dependency QR Code generator (ISO/IEC 18004 compliant, Byte mode, Versions 1-8, ECC L/M).
// Produces razor-sharp scannable SVG QR codes for live judge demos without external libraries or network calls.
(function (root) {
  'use strict';

  // Alignment pattern center coordinates per version (ISO/IEC 18004 Annex E)
  var ALIGN_POSITIONS = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42]
  };

  // Error correction block tables (ISO/IEC 18004 Table 9)
  // Format: [totalCodewords, ecPerBlock, g1Blocks, g1DataCW, g2Blocks, g2DataCW]
  var EC_TABLES = {
    L: {
      1: [26, 7, 1, 19, 0, 0],
      2: [44, 10, 1, 34, 0, 0],
      3: [70, 15, 1, 55, 0, 0],
      4: [100, 20, 1, 80, 0, 0],
      5: [134, 26, 1, 108, 0, 0],
      6: [172, 18, 2, 68, 0, 0],
      7: [196, 20, 2, 78, 0, 0],
      8: [242, 24, 2, 97, 0, 0]
    },
    M: {
      1: [26, 10, 1, 16, 0, 0],
      2: [44, 16, 1, 28, 0, 0],
      3: [70, 26, 1, 44, 0, 0],
      4: [100, 18, 2, 32, 0, 0],
      5: [134, 24, 2, 43, 0, 0],
      6: [172, 16, 4, 27, 0, 0],
      7: [196, 18, 4, 31, 0, 0],
      8: [242, 22, 2, 38, 2, 39]
    }
  };

  // Format indicator bits for EC level (ISO/IEC 18004 Table 12): L=01, M=00
  var EC_FORMAT_BITS = { L: 1, M: 0 };

  // GF(256) log/antilog tables using primitive polynomial 0x11D (x^8 + x^4 + x^3 + x^2 + 1)
  var GF_EXP = new Array(512);
  var GF_LOG = new Array(256);
  (function initGF() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) {
      GF_EXP[j] = GF_EXP[j - 255];
    }
    GF_LOG[0] = 0;
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1);
      for (var k = 0; k < next.length; k++) next[k] = 0;
      var rootVal = GF_EXP[i];
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], rootVal);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder(data, ecCount) {
    var gen = rsGeneratorPoly(ecCount);
    var rem = new Array(ecCount);
    for (var i = 0; i < ecCount; i++) rem[i] = 0;

    for (var d = 0; d < data.length; d++) {
      var factor = data[d] ^ rem[0];
      rem.shift();
      rem.push(0);
      if (factor !== 0) {
        for (var j = 0; j < ecCount; j++) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  function toUtf8Bytes(str) {
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6));
        bytes.push(0x80 | (code & 0x3f));
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        var lo = str.charCodeAt(++i);
        var cp = 0x10000 + (((code & 0x3ff) << 10) | (lo & 0x3ff));
        bytes.push(0xf0 | (cp >> 18));
        bytes.push(0x80 | ((cp >> 12) & 0x3f));
        bytes.push(0x80 | ((cp >> 6) & 0x3f));
        bytes.push(0x80 | (cp & 0x3f));
      } else {
        bytes.push(0xe0 | (code >> 12));
        bytes.push(0x80 | ((code >> 6) & 0x3f));
        bytes.push(0x80 | (code & 0x3f));
      }
    }
    return bytes;
  }

  function chooseVersion(byteLen, ecLevel) {
    var table = EC_TABLES[ecLevel];
    for (var v = 1; v <= 8; v++) {
      var info = table[v];
      var dataCW = info[2] * info[3] + info[4] * info[5];
      // Byte mode for Versions 1-9: 4-bit mode + 8-bit char count = 12 bits overhead -> max bytes = dataCW - 2
      var capacityBytes = Math.floor((dataCW * 8 - 12) / 8);
      if (byteLen <= capacityBytes) return v;
    }
    return -1;
  }

  function buildDataCodewords(bytes, version, ecLevel) {
    var info = EC_TABLES[ecLevel][version];
    var totalDataCW = info[2] * info[3] + info[4] * info[5];
    var totalDataBits = totalDataCW * 8;
    var bits = [];

    function pushBits(val, len) {
      for (var i = len - 1; i >= 0; i--) {
        bits.push((val >> i) & 1);
      }
    }

    // Mode indicator: Byte mode (0100)
    pushBits(0x4, 4);
    // Character count indicator (8 bits for versions 1-9)
    pushBits(bytes.length, 8);
    // Data bytes
    for (var i = 0; i < bytes.length; i++) {
      pushBits(bytes[i], 8);
    }
    // Terminator (up to 4 zero bits)
    var termLen = Math.min(4, totalDataBits - bits.length);
    for (var t = 0; t < termLen; t++) bits.push(0);
    // Pad to byte boundary
    while (bits.length % 8 !== 0) bits.push(0);

    var codewords = [];
    for (var b = 0; b < bits.length; b += 8) {
      var cw = 0;
      for (var k = 0; k < 8; k++) cw = (cw << 1) | bits[b + k];
      codewords.push(cw);
    }
    // Pad codewords alternating 0xEC, 0x11
    var padIndex = 0;
    while (codewords.length < totalDataCW) {
      codewords.push(padIndex % 2 === 0 ? 0xec : 0x11);
      padIndex++;
    }
    return codewords;
  }

  function interleaveBlocks(dataCW, version, ecLevel) {
    var info = EC_TABLES[ecLevel][version];
    var ecPerBlock = info[1];
    var g1Blocks = info[2];
    var g1DataLen = info[3];
    var g2Blocks = info[4];
    var g2DataLen = info[5];

    var dataBlocks = [];
    var ecBlocks = [];
    var offset = 0;

    for (var i = 0; i < g1Blocks; i++) {
      var blk1 = dataCW.slice(offset, offset + g1DataLen);
      offset += g1DataLen;
      dataBlocks.push(blk1);
      ecBlocks.push(rsComputeRemainder(blk1, ecPerBlock));
    }
    for (var j = 0; j < g2Blocks; j++) {
      var blk2 = dataCW.slice(offset, offset + g2DataLen);
      offset += g2DataLen;
      dataBlocks.push(blk2);
      ecBlocks.push(rsComputeRemainder(blk2, ecPerBlock));
    }

    var maxDataLen = Math.max(g1DataLen, g2DataLen);
    var out = [];
    for (var c = 0; c < maxDataLen; c++) {
      for (var b = 0; b < dataBlocks.length; b++) {
        if (c < dataBlocks[b].length) out.push(dataBlocks[b][c]);
      }
    }
    for (var e = 0; e < ecPerBlock; e++) {
      for (var eb = 0; eb < ecBlocks.length; eb++) {
        out.push(ecBlocks[eb][e]);
      }
    }
    return out;
  }

  function computeFormatBits(ecLevel, mask) {
    var data = (EC_FORMAT_BITS[ecLevel] << 3) | (mask & 7);
    var rem = data << 10;
    for (var i = 14; i >= 10; i--) {
      if ((rem >> i) & 1) {
        rem ^= (0x537 << (i - 10));
      }
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function computeVersionBits(version) {
    var rem = version << 12;
    for (var i = 17; i >= 12; i--) {
      if ((rem >> i) & 1) {
        rem ^= (0x1f25 << (i - 12));
      }
    }
    return (version << 12) | rem;
  }

  function createEmptyGrid(size, fill) {
    var g = new Array(size);
    for (var r = 0; r < size; r++) {
      var row = new Array(size);
      for (var c = 0; c < size; c++) row[c] = fill;
      g[r] = row;
    }
    return g;
  }

  function placeFunctionPatterns(modules, isFunc, version) {
    var size = modules.length;

    function setFunc(r, c, val) {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        modules[r][c] = val ? 1 : 0;
        isFunc[r][c] = true;
      }
    }

    // 1. Finder patterns (7x7) + 1-module white separators
    function drawFinder(top, left) {
      for (var dr = -1; dr <= 7; dr++) {
        for (var dc = -1; dc <= 7; dc++) {
          var r = top + dr;
          var c = left + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          var inOuter = (dr === 0 || dr === 6 || dc === 0 || dc === 6) && dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          var inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setFunc(r, c, inOuter || inInner);
        }
      }
    }
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // 2. Timing patterns (row 6 and col 6)
    for (var i = 8; i < size - 8; i++) {
      var bit = (i % 2 === 0);
      setFunc(6, i, bit);
      setFunc(i, 6, bit);
    }

    // 3. Alignment patterns (5x5 centered at each valid pair)
    var pos = ALIGN_POSITIONS[version] || [];
    for (var a = 0; a < pos.length; a++) {
      for (var b = 0; b < pos.length; b++) {
        var ar = pos[a];
        var ac = pos[b];
        // Skip the 3 corners overlapping finder patterns
        if ((a === 0 && b === 0) ||
            (a === 0 && b === pos.length - 1) ||
            (a === pos.length - 1 && b === 0)) {
          continue;
        }
        for (var dr = -2; dr <= 2; dr++) {
          for (var dc = -2; dc <= 2; dc++) {
            var dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(ar + dr, ac + dc, dist !== 1);
          }
        }
      }
    }

    // 4. Reserve format information modules + dark module
    for (var f = 0; f <= 8; f++) {
      if (f !== 6) {
        setFunc(8, f, false);
        setFunc(f, 8, false);
      }
    }
    for (var f2 = 0; f2 < 8; f2++) {
      setFunc(8, size - 1 - f2, false);
      if (f2 < 7) setFunc(size - 1 - f2, 8, false);
    }
    // Always-dark module at (4*V + 9, 8) = (size - 8, 8)
    setFunc(size - 8, 8, true);

    // 5. Version information blocks (Versions 7+)
    if (version >= 7) {
      var vBits = computeVersionBits(version);
      for (var vi = 0; vi < 18; vi++) {
        var vBit = ((vBits >> vi) & 1) === 1;
        var aIdx = size - 11 + (vi % 3);
        var bIdx = Math.floor(vi / 3);
        setFunc(bIdx, aIdx, vBit);
        setFunc(aIdx, bIdx, vBit);
      }
    }
  }

  function writeFormatInfo(modules, ecLevel, mask) {
    var size = modules.length;
    var fmt = computeFormatBits(ecLevel, mask);

    // Top-left copy (bits 14 down to 0)
    var tlCoords = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
    ];
    for (var i = 0; i < 15; i++) {
      var bit = (fmt >> (14 - i)) & 1;
      modules[tlCoords[i][0]][tlCoords[i][1]] = bit;
    }

    // Bottom-left (bits 14..8) and top-right (bits 7..0)
    for (var j = 0; j < 7; j++) {
      modules[size - 1 - j][8] = (fmt >> (14 - j)) & 1;
    }
    for (var k = 0; k < 8; k++) {
      modules[8][size - 8 + k] = (fmt >> (7 - k)) & 1;
    }
    modules[size - 8][8] = 1;
  }

  function placeDataBits(modules, isFunc, codewords) {
    var size = modules.length;
    var totalBits = codewords.length * 8;
    var bitIdx = 0;
    var upward = true;

    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var step = 0; step < size; step++) {
        var r = upward ? (size - 1 - step) : step;
        for (var dx = 0; dx < 2; dx++) {
          var c = right - dx;
          if (isFunc[r][c]) continue;
          var bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          modules[r][c] = bit;
        }
      }
      upward = !upward;
    }
  }

  function maskBit(mask, r, c) {
    switch (mask) {
      case 0: return ((r + c) % 2) === 0;
      case 1: return (r % 2) === 0;
      case 2: return (c % 3) === 0;
      case 3: return ((r + c) % 3) === 0;
      case 4: return ((Math.floor(r / 2) + Math.floor(c / 3)) % 2) === 0;
      case 5: return (((r * c) % 2) + ((r * c) % 3)) === 0;
      case 6: return ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0;
      case 7: return ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0;
      default: return false;
    }
  }

  function applyMaskCopy(baseModules, isFunc, mask) {
    var size = baseModules.length;
    var out = createEmptyGrid(size, 0);
    for (var r = 0; r < size; r++) {
      for (var c = 0; c < size; c++) {
        var v = baseModules[r][c];
        if (!isFunc[r][c] && maskBit(mask, r, c)) v ^= 1;
        out[r][c] = v;
      }
    }
    return out;
  }

  function computePenalty(grid) {
    var size = grid.length;
    var penalty = 0;
    var darkCount = 0;

    // Rule 1: Runs of 5+ same-color modules in rows and columns
    for (var r = 0; r < size; r++) {
      var runColor = grid[r][0];
      var runLen = 1;
      darkCount += runColor;
      for (var c = 1; c < size; c++) {
        var v = grid[r][c];
        darkCount += v;
        if (v === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = v;
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (var col = 0; col < size; col++) {
      var cColor = grid[0][col];
      var cLen = 1;
      for (var row = 1; row < size; row++) {
        var cv = grid[row][col];
        if (cv === cColor) {
          cLen++;
        } else {
          if (cLen >= 5) penalty += 3 + (cLen - 5);
          cColor = cv;
          cLen = 1;
        }
      }
      if (cLen >= 5) penalty += 3 + (cLen - 5);
    }

    // Rule 2: 2x2 blocks of same color
    for (var r2 = 0; r2 < size - 1; r2++) {
      for (var c2 = 0; c2 < size - 1; c2++) {
        var val = grid[r2][c2];
        if (val === grid[r2][c2 + 1] && val === grid[r2 + 1][c2] && val === grid[r2 + 1][c2 + 1]) {
          penalty += 3;
        }
      }
    }

    // Rule 3: Finder-like 1:1:3:1:1 patterns preceded or followed by 4 light modules
    function checkFinderRun(arr) {
      var p = 0;
      for (var i = 0; i <= arr.length - 11; i++) {
        var pat1 = arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 &&
          arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
          arr[i + 7] === 0 && arr[i + 8] === 0 && arr[i + 9] === 0 && arr[i + 10] === 0;
        var pat2 = arr[i] === 0 && arr[i + 1] === 0 && arr[i + 2] === 0 && arr[i + 3] === 0 &&
          arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
          arr[i + 7] === 1 && arr[i + 8] === 1 && arr[i + 9] === 0 && arr[i + 10] === 1;
        if (pat1 || pat2) p += 40;
      }
      return p;
    }
    for (var r3 = 0; r3 < size; r3++) {
      penalty += checkFinderRun(grid[r3]);
    }
    for (var c3 = 0; c3 < size; c3++) {
      var colArr = new Array(size);
      for (var rr = 0; rr < size; rr++) colArr[rr] = grid[rr][c3];
      penalty += checkFinderRun(colArr);
    }

    // Rule 4: Balance of dark and light modules
    var total = size * size;
    var pct = (darkCount * 100) / total;
    var k = Math.floor(Math.abs(pct - 50) / 5);
    penalty += k * 10;

    return penalty;
  }

  function encode(text, options) {
    var opts = options || {};
    var ecLevel = opts.ecLevel === 'L' ? 'L' : 'M';
    var bytes = toUtf8Bytes(String(text || ''));
    var version = chooseVersion(bytes.length, ecLevel);
    if (version < 0 && ecLevel === 'M') {
      ecLevel = 'L';
      version = chooseVersion(bytes.length, ecLevel);
    }
    if (version < 0) {
      throw new Error('QR payload exceeds Version 8 capacity (' + bytes.length + ' bytes)');
    }

    var size = 17 + 4 * version;
    var dataCW = buildDataCodewords(bytes, version, ecLevel);
    var fullCW = interleaveBlocks(dataCW, version, ecLevel);

    var baseModules = createEmptyGrid(size, 0);
    var isFunc = createEmptyGrid(size, false);
    placeFunctionPatterns(baseModules, isFunc, version);
    placeDataBits(baseModules, isFunc, fullCW);

    var bestMask = 0;
    var bestScore = Infinity;
    var bestGrid = null;

    for (var mask = 0; mask < 8; mask++) {
      var candidate = applyMaskCopy(baseModules, isFunc, mask);
      writeFormatInfo(candidate, ecLevel, mask);
      var score = computePenalty(candidate);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
        bestGrid = candidate;
      }
    }

    return {
      version: version,
      ecLevel: ecLevel,
      mask: bestMask,
      size: size,
      modules: bestGrid
    };
  }

  function toSvg(text, options) {
    var opts = options || {};
    var margin = typeof opts.margin === 'number' ? opts.margin : 4;
    var dark = opts.dark || '#14171a';
    var light = opts.light || '#ffffff';
    var qr = encode(text, opts);
    var size = qr.size;
    var viewSize = size + margin * 2;
    var parts = [];

    // Merge consecutive dark modules per row into clean horizontal rectangles
    for (var r = 0; r < size; r++) {
      var row = qr.modules[r];
      var c = 0;
      while (c < size) {
        if (row[c] === 1) {
          var start = c;
          while (c < size && row[c] === 1) c++;
          var w = c - start;
          parts.push('M' + (start + margin) + ',' + (r + margin) + 'h' + w + 'v1h-' + w + 'z');
        } else {
          c++;
        }
      }
    }

    var label = String(opts.ariaLabel || ('QR code for ' + text)).replace(/"/g, '&quot;');
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + viewSize + ' ' + viewSize +
      '" role="img" aria-label="' + label + '" shape-rendering="crispEdges">' +
      '<rect width="100%" height="100%" fill="' + light + '"/>' +
      '<path d="' + parts.join('') + '" fill="' + dark + '"/>' +
      '</svg>';
  }

  var api = {
    encode: encode,
    toSvg: toSvg,
    _internal: {
      computeFormatBits: computeFormatBits,
      computeVersionBits: computeVersionBits,
      rsComputeRemainder: rsComputeRemainder
    }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ResQQR = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
