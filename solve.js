// A faster drop-in for makefun-diff 1.0.0.
//
// Same answer on every input, produced by a different route: lines are
// interned to small integers (so the search compares ints, not strings),
// and the greedy Myers search keeps its furthest-reached counts in flat
// Int32Array rows, one row per edit distance, then walks back from the
// finish to read the script off. No objects are built inside the search.
//
// Coordinates here count consumed lines: a state (u, v) has taken u old
// lines and v new lines. A diagonal k is u - v. Deleting takes the next
// old line (u grows by one); inserting takes the next new line (v grows
// by one); a snake takes equal lines on both sides at once. The search
// visits edit distances 0, 1, 2, ... and, at each, diagonals from -d to
// d; the first state that has taken both texts is the script, exactly
// as the reference's rule picks it: at each diagonal the candidate
// further into the old text wins, and a deletion wins a tie.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

// Run kinds, as small ints so the search and the renderer share them.
const KEEP = 0;
const DEL = 1;
const INS = 2;

// A line id with its top bit set is a last line that ends its text
// without a newline; without the bit it is a line that ends with one.
// Two lines are the same only when their ids match, so a trailing
// line "ab" and a mid-text line "ab\n" never compare equal.
const NONL = 0x40000000;

// Diagonals this search never reached.
const UNREACHED = -1;

/**
 * Split a text into its lines and intern them to ids.
 *
 * Returns { parts, ids, count, noNL }: parts are the raw pieces between
 * "\n"s (so a line's text is parts[i] plus "\n", except the last when
 * the text ends without one), ids are the interned line ids, count is
 * the line count, and noNL says the last line has no newline. The
 * empty text has no lines. ids are shared with the other text through
 * the same table, so equal lines in the two texts get equal ids.
 */
function internLines(text, table) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const count = parts[last] === '' ? last : parts.length;
  const noNL = parts[last] !== '';
  const ids = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const key = parts[i];
    let id = table.get(key);
    if (id === undefined) {
      id = table.size;
      table.set(key, id);
    }
    ids[i] = noNL && i === count - 1 ? id | NONL : id;
  }
  return { parts, ids, count, noNL };
}

/**
 * The greedy search over the middle slices A[0..n), B[0..m).
 *
 * The furthest-reached counts live in one flat scratch buffer, row d
 * starting at offset d*d and holding diagonals -d..d at offsets
 * d*d + (k + d). The buffer is kept between cases, so the search
 * allocates almost nothing after the first case grows it. Returns
 * { d, k }: d is the edit distance of the first state to take both
 * texts, k its diagonal; the rows stay in the buffer for the readback.
 */
let traceBuf = new Int32Array(1 << 24);

function searchRows(A, B, n, m) {
  // Distance 0: the snake from the start.
  let u = 0;
  while (u < n && u < m && A[u] === B[u]) u++;
  traceBuf[0] = u;
  if (u === n && u === m) return { d: 0, k: 0 };

  for (let d = 1; d <= n + m; d++) {
    const need = (d + 1) * (d + 1);
    if (traceBuf.length < need) {
      const grown = new Int32Array(traceBuf.length * 2 > need ? traceBuf.length * 2 : need);
      grown.set(traceBuf.subarray(0, d * d));
      traceBuf = grown;
    }
    const base = d * d;
    const prevBase = (d - 1) * (d - 1);
    // Diagonal k sits at index base + (k + d); its deletion
    // predecessor is diagonal k - 1 of the previous row (index
    // prevBase + (k + d - 2)) and its insertion predecessor is
    // diagonal k + 1 (index prevBase + (k + d)).
    for (let k = -d, j = 0; k <= d; k += 2, j += 2) {
      let next;
      if (j === 0) {
        // Only an insertion can reach the lowest diagonal.
        const from = traceBuf[prevBase];
        next = from !== UNREACHED && from - (k + 1) < m ? from : UNREACHED;
      } else if (j === 2 * d) {
        // Only a deletion can reach the highest diagonal.
        const from = traceBuf[prevBase + 2 * d - 2];
        next = from !== UNREACHED && from < n ? from + 1 : UNREACHED;
      } else {
        const delFrom = traceBuf[prevBase + j - 2];
        const insFrom = traceBuf[prevBase + j];
        const canDel = delFrom !== UNREACHED && delFrom < n;
        const canIns = insFrom !== UNREACHED && insFrom - (k + 1) < m;
        if (!canDel && !canIns) {
          traceBuf[base + j] = UNREACHED;
          continue;
        }
        // Further into the old text wins; a deletion wins a tie.
        next = canDel && (!canIns || delFrom + 1 >= insFrom) ? delFrom + 1 : insFrom;
      }
      if (next === UNREACHED) {
        traceBuf[base + j] = UNREACHED;
        continue;
      }
      // Follow the snake from the step just taken: v is u - k, so
      // the snake runs while u is below both n and m + k.
      u = next;
      const lim = n < m + k ? n : m + k;
      while (u < lim && A[u] === B[u - k]) u++;
      traceBuf[base + j] = u;
      if (u === n && u - k === m) return { d, k };
    }
  }
  throw new Error('diff: the search ended without reaching both ends');
}

/**
 * Read the edit script back from the search rows.
 *
 * Walks from the finish (distance d, diagonal k, both texts taken)
 * down to distance 0, re-deciding each step the way the search did,
 * and collects the runs in reverse: one edit per distance, with the
 * snake of kept lines that followed it. Returns the runs in order,
 * consecutive runs of one kind merged.
 */
function readRuns(found, n, m) {
  const { d: total, k: endK } = found;
  const rev = [];
  let k = endK;
  let u = n;
  for (let d = total; d >= 1; d--) {
    const prevBase = (d - 1) * (d - 1);
    const j = k + d;
    const delFrom = j >= 2 ? traceBuf[prevBase + j - 2] : UNREACHED;
    const insFrom = j <= 2 * d - 2 ? traceBuf[prevBase + j] : UNREACHED;
    const canDel = delFrom !== UNREACHED && delFrom < n;
    const canIns = insFrom !== UNREACHED && insFrom - (k + 1) < m;
    let step;
    let before;
    const curU = u;
    if (canDel && (!canIns || delFrom + 1 >= insFrom)) {
      step = DEL;
      before = delFrom + 1;
      u = delFrom;
      k = k - 1;
    } else {
      step = INS;
      before = insFrom;
      u = insFrom;
      k = k + 1;
    }
    const kept = curU - before;
    if (kept > 0) rev.push([KEEP, kept]);
    rev.push([step, 1]);
  }
  if (u > 0) rev.push([KEEP, u]);
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const [kind, count] = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/** Render one line of the patch: the op, the line, and "%" when the line ends its text without a newline. */
function renderLine(out, op, text, hasNL) {
  out.push(op, text, hasNL ? '\n' : '\n%\n');
}

/**
 * makefun-diff 1.0.0's answer for one case's input { old, new }.
 *
 * Lines are cut after every "\n"; a last line without one is a line
 * too. The common prefix is kept, then the common suffix of what is
 * left; between them the greedy search finds the script. The patch
 * lists change runs with up to 3 kept lines around each, and runs at
 * most 6 kept lines apart share a hunk.
 */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const table = new Map();
  const oldText = internLines(input.old, table);
  const newText = internLines(input.new, table);
  const A = oldText.ids;
  const B = newText.ids;
  const n = oldText.count;
  const m = newText.count;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  // The runs of the whole diff: prefix kept, the search's script,
  // suffix kept.
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;
  if (midN > 0 || midM > 0) {
    const found = searchRows(A.subarray(prefix, n - suffix), B.subarray(prefix, m - suffix), midN, midM);
    runs.push(...readRuns(found, midN, midM));
  }
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: stretches of deletions and insertions between
  // kept lines, each at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share
  // one hunk, every kept line between them shown.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const oldParts = oldText.parts;
  const newParts = newText.parts;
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
      for (; at < c.o; at++) renderLine(out, '=', oldParts[at], !(oldText.noNL && at === n - 1));
      for (let i = 0; i < c.dels; i++) renderLine(out, '-', oldParts[c.o + i], !(oldText.noNL && c.o + i === n - 1));
      for (let i = 0; i < c.ins; i++) renderLine(out, '+', newParts[c.p + i], !(newText.noNL && c.p + i === m - 1));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) renderLine(out, '=', oldParts[at], !(oldText.noNL && at === n - 1));
  }
  return out.join('');
}
