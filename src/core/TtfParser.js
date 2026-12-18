/**
 * TtfParser.js
 * Zero-dependency, lazy TrueType (.ttf) parser for WebGL2 Slug rendering.
 *
 * Parses sfnt tables (head, maxp, hhea, OS/2, hmtx, loca, cmap fmt 4/12,
 * kern fmt 0, GPOS PairPos fmt 1/2, plus variable-font fvar/avar/gvar/HVAR
 * and the GDEF variation store behind GPOS values) in ~1ms and decodes glyf
 * quadratic Bezier contours lazily per glyph.
 */

function u16(b, p) { return (b[p] << 8) | b[p + 1]; }
function i16(b, p) { const v = (b[p] << 8) | b[p + 1]; return v >= 0x8000 ? v - 0x10000 : v; }
function u32(b, p) { return ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0; }
function i32(b, p) { return (b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]; }
function f2dot14(b, p) { return i16(b, p) / 16384; }
function tag4(b, p) { return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]); }

function readTables(b) {
  const numTables = u16(b, 4);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const p = 12 + i * 16;
    tables[tag4(b, p)] = [u32(b, p + 8), u32(b, p + 12)];
  }
  return tables;
}

function parseCmap(b, off) {
  const nSub = u16(b, off + 2);
  let fmt12 = 0;
  let fmt4 = 0;
  for (let i = 0; i < nSub; i++) {
    const p = off + 4 + i * 8;
    const pid = u16(b, p);
    const eid = u16(b, p + 2);
    const sub = off + u32(b, p + 4);
    const fmt = u16(b, sub);
    if (fmt === 12 && (pid === 0 || (pid === 3 && eid === 10))) fmt12 = sub;
    else if (fmt === 4 && !fmt4 && (pid === 0 || (pid === 3 && eid === 1))) fmt4 = sub;
  }

  if (fmt12) {
    const nGroups = u32(b, fmt12 + 12);
    const groups = new Uint32Array(nGroups * 3);
    for (let i = 0; i < nGroups; i++) {
      const p = fmt12 + 16 + i * 12;
      groups[i * 3] = u32(b, p);
      groups[i * 3 + 1] = u32(b, p + 4);
      groups[i * 3 + 2] = u32(b, p + 8);
    }
    return (cp) => {
      let lo = 0, hi = nGroups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const s = groups[mid * 3];
        if (cp < s) hi = mid - 1;
        else if (cp > groups[mid * 3 + 1]) lo = mid + 1;
        else return groups[mid * 3 + 2] + (cp - s);
      }
      return 0;
    };
  }

  if (fmt4) {
    const segCount = u16(b, fmt4 + 6) >> 1;
    const endOff = fmt4 + 14;
    const startOff = endOff + segCount * 2 + 2;
    const deltaOff = startOff + segCount * 2;
    const rangeOff = deltaOff + segCount * 2;
    const ends = new Uint16Array(segCount);
    const starts = new Uint16Array(segCount);
    const deltas = new Int16Array(segCount);
    const ranges = new Uint16Array(segCount);
    for (let i = 0; i < segCount; i++) {
      ends[i] = u16(b, endOff + i * 2);
      starts[i] = u16(b, startOff + i * 2);
      deltas[i] = i16(b, deltaOff + i * 2);
      ranges[i] = u16(b, rangeOff + i * 2);
    }
    return (cp) => {
      if (cp > 0xffff) return 0;
      let lo = 0, hi = segCount - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cp > ends[mid]) lo = mid + 1;
        else if (cp < starts[mid]) hi = mid - 1;
        else {
          const ro = ranges[mid];
          if (ro === 0) return (cp + deltas[mid]) & 0xffff;
          const idxAddr = rangeOff + mid * 2 + ro + (cp - starts[mid]) * 2;
          const gid = u16(b, idxAddr);
          return gid ? (gid + deltas[mid]) & 0xffff : 0;
        }
      }
      return 0;
    };
  }
  return () => 0;
}

function parseLegacyKern(b, off) {
  const map = new Map();
  const v1 = u16(b, off) === 1;
  let p = off + (v1 ? 8 : 4);
  const nTables = v1 ? u32(b, off + 4) : u16(b, off + 2);
  for (let i = 0; i < nTables; i++) {
    let coverage;
    if (v1) { p += 4; coverage = u16(b, p) & 0xff; p += 4; }
    else { p += 4; coverage = (u16(b, p) >>> 8) & 0x0f; p += 2; }
    if (coverage !== 0) continue;
    const nPairs = u16(b, p); p += 8;
    for (let k = 0; k < nPairs; k++) {
      const l = u16(b, p), r = u16(b, p + 2), v = i16(b, p + 4);
      p += 6;
      if (v) map.set((l << 16) | r, v);
    }
  }
  return (l, r) => map.get((l << 16) | r) || 0;
}

function parseCoverage(b, off) {
  const fmt = u16(b, off);
  const map = new Map();
  if (fmt === 1) {
    const count = u16(b, off + 2);
    for (let i = 0; i < count; i++) map.set(u16(b, off + 4 + i * 2), i);
  } else if (fmt === 2) {
    const count = u16(b, off + 2);
    for (let i = 0; i < count; i++) {
      const p = off + 4 + i * 6;
      const start = u16(b, p), end = u16(b, p + 2), idx = u16(b, p + 4);
      for (let g = start; g <= end; g++) map.set(g, idx + (g - start));
    }
  }
  return map;
}

function parseClassDef(b, off) {
  const fmt = u16(b, off);
  const map = new Map();
  if (fmt === 1) {
    const start = u16(b, off + 2);
    const count = u16(b, off + 4);
    for (let i = 0; i < count; i++) {
      const cls = u16(b, off + 6 + i * 2);
      if (cls) map.set(start + i, cls);
    }
  } else if (fmt === 2) {
    const count = u16(b, off + 2);
    for (let i = 0; i < count; i++) {
      const p = off + 4 + i * 6;
      const start = u16(b, p), end = u16(b, p + 2), cls = u16(b, p + 4);
      if (cls) for (let g = start; g <= end; g++) map.set(g, cls);
    }
  }
  return map;
}

function valueRecordSize(vf) {
  let n = 0;
  for (let bit = 1; bit <= 0x80; bit <<= 1) if (vf & bit) n += 2;
  return n;
}

function valueRecordXAdvance(b, off, vf) {
  if (!(vf & 0x0004)) return 0;
  let p = off;
  if (vf & 0x0001) p += 2;
  if (vf & 0x0002) p += 2;
  return i16(b, p);
}

// In a variable font the xAdvance device offset points at a VariationIndex
// table: where this value's deltas sit in the GDEF variation store.
// `parent` is the table the offset counts from. Returns -1 when there is none.
function valueRecordXAdvanceVariation(b, off, vf, parent) {
  if (!(vf & 0x0040)) return -1;
  let p = off;
  for (let bit = 1; bit < 0x40; bit <<= 1) if (vf & bit) p += 2;
  const device = u16(b, p);
  if (!device || u16(b, parent + device + 4) !== 0x8000) return -1;
  return u16(b, parent + device) * 65536 + u16(b, parent + device + 2);
}

/**
 * Horizontal kerning from GPOS LookupType 2 (PairPos formats 1 and 2).
 * `variation(index)` returns the delta for a VariationIndex at the font's
 * current axis values, or is null for a static font or the default instance.
 */
function parseGposKerning(b, off, variation) {
  const lookupListOff = off + u16(b, off + 8);
  const lookupCount = u16(b, lookupListOff);
  // Within a lookup the first subtable that covers the pair wins. Lookups add up.
  const lookups = [];

  for (let i = 0; i < lookupCount; i++) {
    const lOff = lookupListOff + u16(b, lookupListOff + 2 + i * 2);
    const type = u16(b, lOff);
    const subCount = u16(b, lOff + 4);
    const subtables = [];
    for (let s = 0; s < subCount; s++) {
      let sOff = lOff + u16(b, lOff + 6 + s * 2);
      let curType = type;
      if (curType === 9) {
        curType = u16(b, sOff + 2);
        sOff = sOff + u32(b, sOff + 4);
      }
      if (curType !== 2) continue;
      const fmt = u16(b, sOff);
      const cov = parseCoverage(b, sOff + u16(b, sOff + 2));
      const vf1 = u16(b, sOff + 4);
      const vf2 = u16(b, sOff + 6);
      if (!(vf1 & 0x0004)) continue;
      const sz1 = valueRecordSize(vf1);
      const stride = sz1 + valueRecordSize(vf2);

      if (fmt === 1) {
        const setCount = u16(b, sOff + 8);
        const values = new Map();
        const vars = new Map();
        for (const [left, ci] of cov) {
          if (ci >= setCount) continue;
          const psOff = sOff + u16(b, sOff + 10 + ci * 2);
          const pvCount = u16(b, psOff);
          let p = psOff + 2;
          for (let k = 0; k < pvCount; k++) {
            const key = left * 65536 + u16(b, p);
            values.set(key, valueRecordXAdvance(b, p + 2, vf1));
            const index = valueRecordXAdvanceVariation(b, p + 2, vf1, psOff);
            if (index >= 0) vars.set(key, index);
            p += 2 + stride;
          }
        }
        subtables.push({ values, vars });
      } else if (fmt === 2) {
        const cls1 = parseClassDef(b, sOff + u16(b, sOff + 8));
        const cls2 = parseClassDef(b, sOff + u16(b, sOff + 10));
        const n1 = u16(b, sOff + 12);
        const n2 = u16(b, sOff + 14);
        const matrix = new Int16Array(n1 * n2);
        const vars = vf1 & 0x0040 ? new Float64Array(n1 * n2).fill(-1) : null;
        let p = sOff + 16;
        for (let c = 0; c < n1 * n2; c++) {
          matrix[c] = valueRecordXAdvance(b, p, vf1);
          if (vars) vars[c] = valueRecordXAdvanceVariation(b, p, vf1, sOff);
          p += stride;
        }
        subtables.push({ cov, cls1, cls2, n2, matrix, vars });
      }
    }
    if (subtables.length) lookups.push(subtables);
  }

  if (!lookups.length) return null;
  const delta = (index) => (variation && index >= 0 ? variation(index) : 0);
  const cache = new Map();
  return (l, r) => {
    const key = l * 65536 + r;
    let v = cache.get(key);
    if (v !== undefined) return v;
    v = 0;
    for (const subtables of lookups) {
      for (const t of subtables) {
        if (t.values) {
          const value = t.values.get(key);
          if (value === undefined) continue;
          v += value + delta(t.vars.get(key) ?? -1);
        } else {
          if (!t.cov.has(l)) continue;
          const c = (t.cls1.get(l) || 0) * t.n2 + (t.cls2.get(r) || 0);
          v += t.matrix[c] + (t.vars ? delta(t.vars[c]) : 0);
        }
        break;
      }
    }
    cache.set(key, v);
    return v;
  };
}

// ── Variable font tables: fvar, avar, lazy gvar (16-bit & 32-bit offsets), HVAR ──

function parseFvar(b, off) {
  const axesOff = off + u16(b, off + 4);
  const axisCount = u16(b, off + 8);
  const axisSize = u16(b, off + 10);
  const axes = [];
  for (let i = 0; i < axisCount; i++) {
    const p = axesOff + i * axisSize;
    axes.push({
      tag: tag4(b, p),
      min: i32(b, p + 4) / 65536,
      def: i32(b, p + 8) / 65536,
      max: i32(b, p + 12) / 65536,
    });
  }
  return axes;
}

function parseAvar(b, off) {
  const axisCount = u16(b, off + 6);
  const maps = [];
  let p = off + 8;
  for (let i = 0; i < axisCount; i++) {
    const n = u16(b, p); p += 2;
    const pairs = [];
    for (let k = 0; k < n; k++) {
      pairs.push([f2dot14(b, p), f2dot14(b, p + 2)]);
      p += 4;
    }
    maps.push(pairs);
  }
  return maps;
}

function normalizeAxes(axes, avar, values) {
  if (!axes || !values) return null;
  const out = new Float32Array(axes.length);
  let anyNonZero = false;
  for (let i = 0; i < axes.length; i++) {
    const ax = axes[i];
    const v = typeof values[ax.tag] === "number" ? values[ax.tag] : ax.def;
    let n = 0;
    if (v < ax.def && ax.def > ax.min) n = Math.max(-1, (v - ax.def) / (ax.def - ax.min));
    else if (v > ax.def && ax.max > ax.def) n = Math.min(1, (v - ax.def) / (ax.max - ax.def));
    const map = avar?.[i];
    if (map && map.length >= 2) {
      if (n <= map[0][0]) n = map[0][1];
      else if (n >= map[map.length - 1][0]) n = map[map.length - 1][1];
      else {
        for (let k = 1; k < map.length; k++) {
          if (n <= map[k][0]) {
            const [f0, t0] = map[k - 1];
            const [f1, t1] = map[k];
            n = f1 === f0 ? t1 : t0 + ((n - f0) / (f1 - f0)) * (t1 - t0);
            break;
          }
        }
      }
    }
    out[i] = n;
    if (Math.abs(n) > 1e-6) anyNonZero = true;
  }
  return anyNonZero ? out : null;
}

function tupleScalar(start, peak, end, coords) {
  let s = 1;
  for (let i = 0; i < coords.length; i++) {
    const p = peak[i];
    if (p === 0) continue;
    const c = coords[i];
    const lo = start ? start[i] : Math.min(p, 0);
    const hi = end ? end[i] : Math.max(p, 0);
    if (c < lo || c > hi) return 0;
    if (c === p) continue;
    s *= c < p ? (c - lo) / (p - lo) : (hi - c) / (hi - p);
  }
  return s;
}

function parseGvarHeader(b, off) {
  const axisCount = u16(b, off + 4);
  const sharedCount = u16(b, off + 6);
  const sharedOff = off + u32(b, off + 8);
  const glyphCount = u16(b, off + 12);
  const flags = u16(b, off + 14);
  const dataOff = off + u32(b, off + 16);
  const longOffsets = (flags & 1) !== 0;

  const offsets = new Uint32Array(glyphCount + 1);
  let p = off + 20;
  if (longOffsets) {
    for (let i = 0; i <= glyphCount; i++) { offsets[i] = u32(b, p); p += 4; }
  } else {
    for (let i = 0; i <= glyphCount; i++) { offsets[i] = u16(b, p) * 2; p += 2; }
  }

  const sharedTuples = new Array(sharedCount);
  for (let i = 0; i < sharedCount; i++) {
    const tp = new Float32Array(axisCount);
    const base = sharedOff + i * axisCount * 2;
    for (let k = 0; k < axisCount; k++) tp[k] = f2dot14(b, base + k * 2);
    sharedTuples[i] = tp;
  }

  return { axisCount, glyphCount, dataOff, offsets, sharedTuples };
}

function readPackedPoints(b, p) {
  let count = b[p++];
  if (count === 0) return [null, p]; // null = all points
  if (count & 0x80) count = ((count & 0x7f) << 8) | b[p++];
  const pts = new Uint16Array(count);
  let acc = 0;
  let out = 0;
  while (out < count) {
    const ctrl = b[p++];
    const words = (ctrl & 0x80) !== 0;
    const run = (ctrl & 0x7f) + 1;
    for (let k = 0; k < run && out < count; k++) {
      const inc = words ? (p += 2, u16(b, p - 2)) : b[p++];
      acc += inc;
      pts[out++] = acc;
    }
  }
  return [pts, p];
}

function readPackedDeltas(b, sb, p, count) {
  const out = new Int16Array(count);
  let idx = 0;
  while (idx < count) {
    const ctrl = b[p++];
    const run = (ctrl & 0x3f) + 1;
    if (ctrl & 0x80) {
      idx += run; // zero run
    } else if (ctrl & 0x40) {
      for (let k = 0; k < run && idx < count; k++) { out[idx++] = i16(b, p); p += 2; }
    } else {
      for (let k = 0; k < run && idx < count; k++) out[idx++] = sb[p++];
    }
  }
  return [out, p];
}

function iupAxis(orig, touchedMask, delta, start, end) {
  const touched = [];
  for (let i = start; i <= end; i++) if (touchedMask[i]) touched.push(i);
  if (touched.length === 0) return;
  if (touched.length === 1) {
    const d = delta[touched[0]];
    for (let i = start; i <= end; i++) delta[i] = d;
    return;
  }
  const len = end - start + 1;
  for (let t = 0; t < touched.length; t++) {
    const p1 = touched[t];
    const p2 = touched[(t + 1) % touched.length];
    const c1 = orig[p1], c2 = orig[p2];
    const d1 = delta[p1], d2 = delta[p2];
    let cur = start + ((p1 - start + 1) % len);
    while (cur !== p2) {
      const ci = orig[cur];
      if (c1 === c2) {
        delta[cur] = d1 === d2 ? d1 : 0;
      } else if (ci <= Math.min(c1, c2)) {
        delta[cur] = c1 < c2 ? d1 : d2;
      } else if (ci >= Math.max(c1, c2)) {
        delta[cur] = c1 > c2 ? d1 : d2;
      } else {
        delta[cur] = d1 + (d2 - d1) * ((ci - c1) / (c2 - c1));
      }
      cur = start + ((cur - start + 1) % len);
    }
  }
}

/** Applies lazy gvar deltas for one glyph directly to (xs, ys) in place. */
function applyGvarDeltas(b, sb, gvar, gid, normCoords, xs, ys, endPts) {
  if (!gvar || !normCoords || gid >= gvar.glyphCount) return;
  const startOff = gvar.offsets[gid];
  const endOff = gvar.offsets[gid + 1];
  if (startOff === endOff) return;

  const base = gvar.dataOff + startOff;
  let p = base;
  const tvCountRaw = u16(b, p); p += 2;
  const hasSharedPoints = (tvCountRaw & 0x8000) !== 0;
  const tvCount = tvCountRaw & 0x0fff;
  const dataOff = u16(b, p); p += 2;

  const headers = new Array(tvCount);
  const ac = gvar.axisCount;
  for (let t = 0; t < tvCount; t++) {
    const dataSize = u16(b, p); p += 2;
    const tupleIdx = u16(b, p); p += 2;
    let peak = gvar.sharedTuples[tupleIdx & 0x0fff];
    let start = null, end = null;
    if (tupleIdx & 0x8000) {
      peak = new Float32Array(ac);
      for (let k = 0; k < ac; k++) { peak[k] = f2dot14(b, p); p += 2; }
    }
    if (tupleIdx & 0x4000) {
      start = new Float32Array(ac);
      end = new Float32Array(ac);
      for (let k = 0; k < ac; k++) { start[k] = f2dot14(b, p); p += 2; }
      for (let k = 0; k < ac; k++) { end[k] = f2dot14(b, p); p += 2; }
    }
    headers[t] = {
      dataSize,
      privatePts: (tupleIdx & 0x2000) !== 0,
      scalar: tupleScalar(start, peak, end, normCoords),
    };
  }

  let dp = base + dataOff;
  let sharedPts = null;
  if (hasSharedPoints) {
    [sharedPts, dp] = readPackedPoints(b, dp);
  }

  const numPts = xs.length;
  const totalWithPhantoms = numPts + 4;
  const origX = new Float32Array(xs);
  const origY = new Float32Array(ys);

  for (let t = 0; t < tvCount; t++) {
    const h = headers[t];
    const nextDp = dp + h.dataSize;
    if (Math.abs(h.scalar) < 1e-6) {
      dp = nextDp;
      continue;
    }
    let pts = sharedPts;
    if (h.privatePts) [pts, dp] = readPackedPoints(b, dp);
    const nDeltas = pts ? pts.length : totalWithPhantoms;
    let dxRaw, dyRaw;
    [dxRaw, dp] = readPackedDeltas(b, sb, dp, nDeltas);
    [dyRaw, dp] = readPackedDeltas(b, sb, dp, nDeltas);
    dp = nextDp;

    if (!pts) {
      for (let i = 0; i < numPts; i++) {
        xs[i] += h.scalar * dxRaw[i];
        ys[i] += h.scalar * dyRaw[i];
      }
    } else {
      const dx = new Float32Array(numPts);
      const dy = new Float32Array(numPts);
      const touched = new Uint8Array(numPts);
      for (let i = 0; i < pts.length; i++) {
        const pi = pts[i];
        if (pi < numPts) {
          dx[pi] = dxRaw[i];
          dy[pi] = dyRaw[i];
          touched[pi] = 1;
        }
      }
      if (endPts) {
        for (let c = 0; c < endPts.length; c++) {
          const s = c === 0 ? 0 : endPts[c - 1] + 1;
          const e = endPts[c];
          iupAxis(origX, touched, dx, s, e);
          iupAxis(origY, touched, dy, s, e);
        }
      }
      for (let i = 0; i < numPts; i++) {
        xs[i] += h.scalar * dx[i];
        ys[i] += h.scalar * dy[i];
      }
    }
  }
}

// ItemVariationStore: rows of per-region deltas, shared by HVAR (advances)
// and GDEF (GPOS values). Returns (outer, inner, coords) => delta in font units.
function parseItemVariationStore(b, sb, ivsOff) {
  const regionListOff = ivsOff + u32(b, ivsOff + 2);
  const axisCount = u16(b, regionListOff);
  const regionCount = u16(b, regionListOff + 2);
  const regions = new Array(regionCount);
  let rp = regionListOff + 4;
  for (let r = 0; r < regionCount; r++) {
    const start = new Float32Array(axisCount);
    const peak = new Float32Array(axisCount);
    const end = new Float32Array(axisCount);
    for (let a = 0; a < axisCount; a++) {
      start[a] = f2dot14(b, rp);
      peak[a] = f2dot14(b, rp + 2);
      end[a] = f2dot14(b, rp + 4);
      rp += 6;
    }
    regions[r] = [start, peak, end];
  }

  const dataCount = u16(b, ivsOff + 6);
  const dataSets = new Array(dataCount);
  for (let d = 0; d < dataCount; d++) {
    const dsOff = ivsOff + u32(b, ivsOff + 8 + d * 4);
    const itemCount = u16(b, dsOff);
    const wordDeltaCountRaw = u16(b, dsOff + 2);
    const longWords = (wordDeltaCountRaw & 0x8000) !== 0;
    const wordCount = wordDeltaCountRaw & 0x7fff;
    const regIdxCount = u16(b, dsOff + 4);
    const regIndices = new Uint16Array(regIdxCount);
    let dp = dsOff + 6;
    for (let k = 0; k < regIdxCount; k++) { regIndices[k] = u16(b, dp); dp += 2; }
    const rowBytes = longWords ? wordCount * 4 + (regIdxCount - wordCount) * 2 : wordCount * 2 + (regIdxCount - wordCount);
    dataSets[d] = { itemCount, longWords, wordCount, regIndices, rowBytes, dataStart: dp };
  }

  return (outer, inner, coords) => {
    const ds = dataSets[outer];
    if (!ds || inner >= ds.itemCount) return 0;
    let p = ds.dataStart + inner * ds.rowBytes;
    let acc = 0;
    for (let k = 0; k < ds.regIndices.length; k++) {
      let delta;
      if (ds.longWords) {
        delta = k < ds.wordCount ? (p += 4, i32(b, p - 4)) : (p += 2, i16(b, p - 2));
      } else {
        delta = k < ds.wordCount ? (p += 2, i16(b, p - 2)) : sb[p++];
      }
      if (delta !== 0) {
        const reg = regions[ds.regIndices[k]];
        acc += tupleScalar(reg[0], reg[1], reg[2], coords) * delta;
      }
    }
    return acc;
  };
}

function parseHvar(b, sb, off) {
  const store = parseItemVariationStore(b, sb, off + u32(b, off + 4));
  const advMapOff = u32(b, off + 8);
  if (!advMapOff) return (gid, coords) => (coords ? store(0, gid, coords) : 0);

  const mOff = off + advMapOff;
  const fmt = b[mOff];
  const entryFmt = b[mOff + 1];
  const mapCount = fmt === 0 ? u16(b, mOff + 2) : u32(b, mOff + 2);
  const entriesOff = mOff + (fmt === 0 ? 4 : 6);
  const innerBits = (entryFmt & 0x0f) + 1;
  const entrySize = ((entryFmt >> 4) & 0x03) + 1;
  return (gid, coords) => {
    if (!coords) return 0;
    let v = 0;
    const ep = entriesOff + Math.min(gid, mapCount - 1) * entrySize;
    for (let k = 0; k < entrySize; k++) v = v * 256 + b[ep + k];
    return store(Math.floor(v / 2 ** innerBits), v % 2 ** innerBits, coords);
  };
}

// ── Simple glyf contour decoding ──

function decodeSimpleContours(b, sb, p, noc, gid, gvar, normCoords, scale, m11, m12, m21, m22, tx, ty, outContours) {
  const endPts = new Uint16Array(noc);
  for (let i = 0; i < noc; i++) { endPts[i] = u16(b, p); p += 2; }
  const instLen = u16(b, p); p += 2 + instLen;
  const numPts = endPts[noc - 1] + 1;

  const flags = new Uint8Array(numPts);
  for (let i = 0; i < numPts; i++) {
    const f = b[p++];
    flags[i] = f;
    if (f & 8) {
      const rep = b[p++];
      for (let k = 0; k < rep; k++) flags[++i] = f;
    }
  }

  const xs = new Float32Array(numPts);
  const ys = new Float32Array(numPts);
  let acc = 0;
  for (let i = 0; i < numPts; i++) {
    const f = flags[i];
    if (f & 2) acc += (f & 16) ? b[p++] : -b[p++];
    else if (!(f & 16)) { acc += i16(b, p); p += 2; }
    xs[i] = acc;
  }
  acc = 0;
  for (let i = 0; i < numPts; i++) {
    const f = flags[i];
    if (f & 4) acc += (f & 32) ? b[p++] : -b[p++];
    else if (!(f & 32)) { acc += i16(b, p); p += 2; }
    ys[i] = acc;
  }

  if (gvar && normCoords) {
    applyGvarDeltas(b, sb, gvar, gid, normCoords, xs, ys, endPts);
  }

  const txX = (x, y) => (x * m11 + y * m21 + tx) * scale;
  const txY = (x, y) => (x * m12 + y * m22 + ty) * scale;

  for (let c = 0; c < noc; c++) {
    const start = c === 0 ? 0 : endPts[c - 1] + 1;
    const end = endPts[c];
    const len = end - start + 1;
    if (len < 2) continue;

    const curves = [];
    const firstOn = (flags[start] & 1) !== 0;
    const lastOn = (flags[end] & 1) !== 0;

    let curX, curY, idx;
    if (firstOn) {
      curX = txX(xs[start], ys[start]);
      curY = txY(xs[start], ys[start]);
      idx = start + 1;
    } else if (lastOn) {
      curX = txX(xs[end], ys[end]);
      curY = txY(xs[end], ys[end]);
      idx = start;
    } else {
      const mx = (xs[end] + xs[start]) * 0.5;
      const my = (ys[end] + ys[start]) * 0.5;
      curX = txX(mx, my);
      curY = txY(mx, my);
      idx = start;
    }
    const startX = curX;
    const startY = curY;

    const total = firstOn || lastOn ? len - 1 : len;
    for (let step = 0; step < total; step++) {
      const i = start + ((idx - start + step) % len);
      const px = txX(xs[i], ys[i]);
      const py = txY(xs[i], ys[i]);
      if (flags[i] & 1) {
        if (px !== curX || py !== curY) {
          curves.push({ p1x: curX, p1y: curY, p2x: px, p2y: py, p3x: px, p3y: py });
        }
        curX = px;
        curY = py;
      } else {
        const nextI = start + ((idx - start + step + 1) % len);
        if (step + 1 < total && (flags[nextI] & 1)) {
          const nx = txX(xs[nextI], ys[nextI]);
          const ny = txY(xs[nextI], ys[nextI]);
          curves.push({ p1x: curX, p1y: curY, p2x: px, p2y: py, p3x: nx, p3y: ny });
          curX = nx;
          curY = ny;
          step++;
        } else {
          let nx, ny;
          if (step + 1 === total) {
            nx = startX;
            ny = startY;
          } else {
            nx = (px + txX(xs[nextI], ys[nextI])) * 0.5;
            ny = (py + txY(xs[nextI], ys[nextI])) * 0.5;
          }
          curves.push({ p1x: curX, p1y: curY, p2x: px, p2y: py, p3x: nx, p3y: ny });
          curX = nx;
          curY = ny;
        }
      }
    }
    if (curX !== startX || curY !== startY) {
      curves.push({ p1x: curX, p1y: curY, p2x: startX, p2y: startY, p3x: startX, p3y: startY });
    }
    if (curves.length) outContours.push(curves);
  }
}

/**
 * Parses a TrueType (.ttf) ArrayBuffer into a lazy font instance.
 * Optional `axes` selects variable-font coordinates, e.g. `{ wght: 400 }`.
 */
export function parseTtf(arrayBuffer, { axes: axisValues = null } = {}) {
  const b = new Uint8Array(arrayBuffer);
  const sb = new Int8Array(arrayBuffer);
  const tables = readTables(b);
  if (!tables.head || !tables.glyf || !tables.loca || !tables.cmap) {
    throw new Error("TtfParser: missing required TrueType tables (head/glyf/loca/cmap)");
  }

  const headOff = tables.head[0];
  const unitsPerEm = u16(b, headOff + 18);
  const locFmt = i16(b, headOff + 50);
  const numGlyphs = u16(b, tables.maxp[0] + 4);

  const hheaOff = tables.hhea[0];
  const ascender = i16(b, hheaOff + 4);
  const descender = i16(b, hheaOff + 6);
  const lineGap = i16(b, hheaOff + 8);
  const numHMetrics = u16(b, hheaOff + 34);

  let sCapHeight = Math.round(unitsPerEm * 0.72);
  if (tables["OS/2"] && tables["OS/2"][1] >= 90) {
    const os2Ver = u16(b, tables["OS/2"][0]);
    if (os2Ver >= 2) {
      const ch = i16(b, tables["OS/2"][0] + 88);
      if (ch > 0) sCapHeight = ch;
    }
  }

  const hmtxOff = tables.hmtx[0];
  const advances = new Uint16Array(numGlyphs);
  let lastAdv = 0;
  for (let i = 0; i < numGlyphs; i++) {
    if (i < numHMetrics) lastAdv = u16(b, hmtxOff + i * 4);
    advances[i] = lastAdv;
  }

  const locaOff = tables.loca[0];
  const loca = new Uint32Array(numGlyphs + 1);
  if (locFmt === 0) {
    for (let i = 0; i <= numGlyphs; i++) loca[i] = u16(b, locaOff + i * 2) * 2;
  } else {
    for (let i = 0; i <= numGlyphs; i++) loca[i] = u32(b, locaOff + i * 4);
  }

  const glyfOff = tables.glyf[0];
  const glyphIdForCodePoint = parseCmap(b, tables.cmap[0]);

  const fvar = tables.fvar ? parseFvar(b, tables.fvar[0]) : null;
  const avar = tables.avar ? parseAvar(b, tables.avar[0]) : null;
  const gvar = fvar && tables.gvar ? parseGvarHeader(b, tables.gvar[0]) : null;
  const hvar = fvar && tables.HVAR ? parseHvar(b, sb, tables.HVAR[0]) : null;
  const normCoords = fvar && axisValues ? normalizeAxes(fvar, avar, axisValues) : null;

  // GDEF 1.3 holds the variation store that GPOS values point into
  let kernVariation = null;
  if (normCoords && tables.GDEF && u16(b, tables.GDEF[0] + 2) >= 3) {
    const storeOff = u32(b, tables.GDEF[0] + 14);
    if (storeOff) {
      const store = parseItemVariationStore(b, sb, tables.GDEF[0] + storeOff);
      kernVariation = (index) => store(Math.floor(index / 65536), index % 65536, normCoords);
    }
  }
  const gposKern = tables.GPOS ? parseGposKerning(b, tables.GPOS[0], kernVariation) : null;
  const legacyKern = !gposKern && tables.kern ? parseLegacyKern(b, tables.kern[0]) : null;
  const kerning = gposKern || legacyKern || (() => 0);

  const scale = 1 / unitsPerEm;
  const glyphCache = new Map();
  const advCache = hvar && normCoords ? new Map() : null;

  function glyphAdvance(gid) {
    if (!advCache) return advances[gid] * scale;
    let a = advCache.get(gid);
    if (a === undefined) {
      a = (advances[gid] + hvar(gid, normCoords)) * scale;
      advCache.set(gid, a);
    }
    return a;
  }

  function decodeGlyph(gid, m11, m12, m21, m22, tx, ty, outContours) {
    if (gid >= numGlyphs || loca[gid] === loca[gid + 1]) return;
    let p = glyfOff + loca[gid];
    const noc = i16(b, p);
    p += 10;
    if (noc > 0) {
      decodeSimpleContours(b, sb, p, noc, gid, gvar, normCoords, scale, m11, m12, m21, m22, tx, ty, outContours);
    } else if (noc < 0) {
      const parts = [];
      let flags;
      do {
        flags = u16(b, p); p += 2;
        const subGid = u16(b, p); p += 2;
        let dx = 0, dy = 0;
        let a = 1, b0 = 0, c0 = 0, d = 1;
        if (flags & 1) {
          dx = i16(b, p); dy = i16(b, p + 2); p += 4;
        } else {
          dx = (b[p] << 24) >> 24; dy = (b[p + 1] << 24) >> 24; p += 2;
        }
        if (!(flags & 2)) { dx = 0; dy = 0; }
        if (flags & 8) { a = d = f2dot14(b, p); p += 2; }
        else if (flags & 64) { a = f2dot14(b, p); d = f2dot14(b, p + 2); p += 4; }
        else if (flags & 128) {
          a = f2dot14(b, p); b0 = f2dot14(b, p + 2);
          c0 = f2dot14(b, p + 4); d = f2dot14(b, p + 6); p += 8;
        }
        parts.push({ subGid, a, b0, c0, d, dx, dy });
      } while (flags & 32);

      if (gvar && normCoords && parts.length) {
        const cx = new Float32Array(parts.length);
        const cy = new Float32Array(parts.length);
        for (let i = 0; i < parts.length; i++) { cx[i] = parts[i].dx; cy[i] = parts[i].dy; }
        applyGvarDeltas(b, sb, gvar, gid, normCoords, cx, cy, null);
        for (let i = 0; i < parts.length; i++) { parts[i].dx = cx[i]; parts[i].dy = cy[i]; }
      }

      for (const part of parts) {
        decodeGlyph(
          part.subGid,
          part.a * m11 + part.b0 * m21, part.a * m12 + part.b0 * m22,
          part.c0 * m11 + part.d * m21, part.c0 * m12 + part.d * m22,
          part.dx * m11 + part.dy * m21 + tx, part.dx * m12 + part.dy * m22 + ty,
          outContours
        );
      }
    }
  }

  function getGlyph(gid) {
    let g = glyphCache.get(gid);
    if (g !== undefined) return g;
    const contours = [];
    decodeGlyph(gid, 1, 0, 0, 1, 0, 0, contours);
    const adv = glyphAdvance(gid);
    if (!contours.length) {
      g = { gid, advance: adv, contours, empty: true, xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
      glyphCache.set(gid, g);
      return g;
    }
    let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
    for (const c of contours) {
      for (const q of c) {
        if (q.p1x < xMin) xMin = q.p1x;
        if (q.p2x < xMin) xMin = q.p2x;
        if (q.p3x < xMin) xMin = q.p3x;
        if (q.p1x > xMax) xMax = q.p1x;
        if (q.p2x > xMax) xMax = q.p2x;
        if (q.p3x > xMax) xMax = q.p3x;
        if (q.p1y < yMin) yMin = q.p1y;
        if (q.p2y < yMin) yMin = q.p2y;
        if (q.p3y < yMin) yMin = q.p3y;
        if (q.p1y > yMax) yMax = q.p1y;
        if (q.p2y > yMax) yMax = q.p2y;
        if (q.p3y > yMax) yMax = q.p3y;
      }
    }
    g = { gid, advance: adv, contours, empty: false, xMin, yMin, xMax, yMax };
    glyphCache.set(gid, g);
    return g;
  }

  function measureLine(text, fontSize) {
    let w = 0;
    let prev = -1;
    for (let i = 0; i < text.length; i++) {
      const cp = text.codePointAt(i);
      if (cp > 0xffff) i++;
      const gid = glyphIdForCodePoint(cp);
      if (prev >= 0) w += kerning(prev, gid) * scale;
      w += glyphAdvance(gid);
      prev = gid;
    }
    return w * fontSize;
  }

  function layoutText(text, fontSize, { maxWidth = Infinity, lineHeight = fontSize * 1.28, align = "left" } = {}) {
    const rawLines = String(text).split(/\r?\n/);
    const lines = [];
    for (const para of rawLines) {
      if (!Number.isFinite(maxWidth) || measureLine(para, fontSize) <= maxWidth) {
        lines.push(para);
        continue;
      }
      const words = para.split(" ");
      let cur = "";
      for (const word of words) {
        const cand = cur ? cur + " " + word : word;
        if (cur && measureLine(cand, fontSize) > maxWidth) {
          lines.push(cur);
          cur = word;
        } else {
          cur = cand;
        }
      }
      if (cur || !para) lines.push(cur);
    }

    const ascPx = ascender * scale * fontSize;
    const glyphs = [];
    let maxW = 0;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const lw = measureLine(line, fontSize);
      if (lw > maxW) maxW = lw;
      let penX = align === "center" ? -lw * 0.5 : (align === "right" ? -lw : 0);
      const baseY = li * lineHeight + ascPx;
      let prev = -1;
      for (let i = 0; i < line.length; i++) {
        const cp = line.codePointAt(i);
        if (cp > 0xffff) i++;
        const gid = glyphIdForCodePoint(cp);
        if (prev >= 0) penX += kerning(prev, gid) * scale * fontSize;
        glyphs.push({ gid, x: penX, y: baseY, size: fontSize });
        penX += glyphAdvance(gid) * fontSize;
        prev = gid;
      }
    }
    return { glyphs, width: maxW, height: lines.length * lineHeight, lines: lines.length };
  }

  /** Creates a new variable-axis view over the same parsed ArrayBuffer without re-fetching. */
  function withAxes(nextAxes) {
    return parseTtf(arrayBuffer, { axes: nextAxes });
  }

  return {
    unitsPerEm,
    ascender: ascender * scale,
    descender: descender * scale,
    lineGap: lineGap * scale,
    capHeight: sCapHeight * scale,
    numGlyphs,
    axes: fvar,
    hasGposKerning: Boolean(gposKern),
    hasLegacyKerning: Boolean(legacyKern),
    glyphIdForCodePoint,
    kerning: (l, r) => kerning(l, r) * scale,
    getGlyph,
    measureLine,
    layoutText,
    withAxes,
  };
}

export async function loadTtf(url, opts = {}) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch font ${url}: ${res.status}`);
  return parseTtf(await res.arrayBuffer(), opts);
}
