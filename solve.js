// Fast drop-in for makefun-diff 1.0.0 (MIT, derived from jsdiff 9.0.0, BSD-3-Clause).
// Returns exactly makefun-diff's patch of { old, new } as one JSON string, by the same
// rule: lines cut after every "\n", common prefix then common suffix kept, then Myers's
// greedy search that prefers a deletion when a deletion and an insertion reach the same
// point, prunes no edge diagonal and follows every run of equal lines as far as it goes;
// patch lines "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", hunks "@ os ol
// ns nl" with 3 kept lines of context and runs at most 6 kept lines apart sharing a hunk,
// "%" after a line that ends its text with no newline.
//
// Speed: lines are interned to small integer ids (one Map lookup per line, integer
// compares in the hot loop), and the search keeps one Int32Array per edit count d of
// the furthest point each diagonal reaches, counted in lines consumed plus one (so a
// fresh zero-filled row already means "no path", and no fill is ever needed), scanned
// by row index instead of by diagonal. The path is rebuilt by walking those rows back
// and re-applying the same tie-break at every step. Nothing is allocated in the inner
// loop.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';
/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds: kept, deleted, inserted. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** No path on a diagonal (a stored row holds lines consumed plus one, so 0 is none). */
const NONE = 0;

/**
 * The edit runs of the slices A[a0 .. a0+n) into B[b0 .. b0+m): [{ kind, count }],
 * in order, by makefun-diff's rule. A and B hold interned line ids.
 */
function editRuns(A, a0, n, B, b0, m) {
  // Vs[d] is, per diagonal k = x - y (x old lines, y new lines consumed), the furthest
  // point d edits reach, stored as x + 1, at index k + d; 0 means no path there.
  // The slices are viewed without copying, so the hot loop indexes them directly.
  const As = A.subarray(a0, a0 + n);
  const Bs = B.subarray(b0, b0 + m);
  const Vs = [];
  let vd = new Int32Array(1);
  // d = 0: the run of equal lines from the first lines.
  let x = 0;
  let y = 0;
  while (x < n && y < m && As[x] === Bs[y]) {
    x++;
    y++;
  }
  vd[0] = x + 1;
  Vs.push(vd);
  if (x >= n && y >= m) return backtrack(Vs, 0, 0, n, m);
  for (let d = 1; d <= n + m; d++) {
    const prev = Vs[d - 1];
    const plen = 2 * d - 1;
    vd = new Int32Array(2 * d + 1);
    let doneK = 0;
    let done = false;
    // j = k + d runs 0, 2, ..., 2d: the (d-1)-paths are prev[j - 2] (a deletion's,
    // diagonal k - 1) and prev[j] (an insertion's, diagonal k + 1). The deletion's
    // path is the insertion's path of the previous step, so it is carried over.
    let k = -d;
    let rm = NONE;
    for (let j = 0; j <= 2 * d; j += 2, k += 2) {
      const ad = j < plen ? prev[j] : NONE;
      // A move past the end of either text is no candidate: the next old line is
      // index rm - 1, the next new line index ad - k - 2.
      const canRm = rm !== NONE && rm <= n;
      const canAd = ad !== NONE && ad - k - 2 < m;
      if (canRm || canAd) {
        // The candidate further into the old text, and the deletion when both reach
        // the same point (scores are the old positions after the move).
        const sDel = canRm ? rm - 1 : -2;
        const sIns = canAd ? ad - 2 : -2;
        let cx = sDel >= sIns ? rm : ad - 1;
        let cy = cx - k;
        // Follow every run of lines equal in both as far as it goes.
        while (cx < n && cy < m && As[cx] === Bs[cy]) {
          cx++;
          cy++;
        }
        vd[j] = cx + 1;
        if (cx >= n && cy >= m) {
          doneK = k;
          done = true;
          break;
        }
      }
      rm = ad;
    }
    Vs.push(vd);
    if (done) return backtrack(Vs, d, doneK, n, m);
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/**
 * The runs of the first path to reach both ends, rebuilt from Vs by walking back
 * from (dEnd, kEnd) and re-applying the same tie-break at every step.
 */
function backtrack(Vs, dEnd, kEnd, n, m) {
  const rev = [];
  let d = dEnd;
  let k = kEnd;
  let cx = Vs[d][k + d] - 1;
  while (d > 0) {
    const prev = Vs[d - 1];
    const plen = 2 * d - 1;
    const j = k + d;
    const rm = j >= 2 ? prev[j - 2] : NONE;
    const ad = j < plen ? prev[j] : NONE;
    const canRm = rm !== NONE && rm <= n;
    const canAd = ad !== NONE && ad - k - 2 < m;
    const sDel = canRm ? rm - 1 : -2;
    const sIns = canAd ? ad - 2 : -2;
    let moveCx;
    let kind;
    let kPrev;
    if (sDel >= sIns) {
      moveCx = rm;
      kind = DELETE;
      kPrev = k - 1;
    } else {
      moveCx = ad - 1;
      kind = INSERT;
      kPrev = k + 1;
    }
    const snake = cx - moveCx;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind, count: 1 });
    cx = kind === DELETE ? rm - 1 : ad - 1;
    k = kPrev;
    d--;
  }
  // d = 0: the opening run of equal lines.
  if (cx > 0) rev.push({ kind: KEEP, count: cx });
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // Tokenize both texts and intern every line to a small id; two lines share an id
  // exactly when they are the same code units, newline or its absence included.
  const map = new Map();
  const strs = [];
  const intern = (s) => {
    let id = map.get(s);
    if (id === undefined) {
      id = strs.length;
      map.set(s, id);
      strs.push(s);
    }
    return id;
  };
  const tokenize = (text) => {
    const parts = text.split('\n');
    const last = parts.length - 1;
    const ids = new Int32Array(last + (parts[last] !== '' ? 1 : 0));
    for (let i = 0; i < last; i++) ids[i] = intern(parts[i] + '\n');
    if (parts[last] !== '') ids[last] = intern(parts[last]);
    return ids;
  };
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;
  if (midN > 0 || midM > 0) runs.push(...editRuns(a, prefix, midN, b, prefix, midM));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', strs[a[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', strs[a[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', strs[b[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', strs[a[at]]));
  }
  return out.join('');
}
