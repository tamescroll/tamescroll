// A CLOSER LOOK AT SMALL FACES IN THUMBNAILS (2026-12-26).
//
// The face model reads one 256x256 picture. A 720x404 thumbnail squeezed
// into it loses two thirds of its width, so a face 40px wide reaches the
// model 14px wide and squashed 1.78:1 -- small faces in group shots are
// what it misses. Two overlapping SQUARE halves are read as well: the same
// face arrives 1.78x wider and in proportion.
//
// PURE. The caller runs the model; this says where to cut and how to put
// the answers together. The whole-picture answer always stands: a tile
// can only ADD a face, never move or remove one.

/** Which parts of a w x h picture to read again, normalised, or []. Only
 * a picture that is clearly not square gains anything. */
export function tilesFor(w, h) {
  if (!(w > 0) || !(h > 0)) return [];
  var wide = w / h;
  if (wide >= 1.3) {
    var tw = h / w;
    return [
      { x1: 0, y1: 0, x2: tw, y2: 1 },
      { x1: 1 - tw, y1: 0, x2: 1, y2: 1 },
    ];
  }
  if (wide <= 1 / 1.3) {
    return [
      { x1: 0, y1: 0, x2: 1, y2: wide },
      { x1: 0, y1: 1 - wide, x2: 1, y2: 1 },
    ];
  }
  return [];
}

function mapBox(f, t) {
  var w = t.x2 - t.x1;
  var h = t.y2 - t.y1;
  var out = Object.assign({}, f, {
    x1: t.x1 + f.x1 * w,
    y1: t.y1 + f.y1 * h,
    x2: t.x1 + f.x2 * w,
    y2: t.y1 + f.y2 * h,
  });
  if (f.marks) {
    out.marks = f.marks.map(function (v, i) {
      return i % 2 ? t.y1 + v * h : t.x1 + v * w;
    });
  }
  return out;
}

// A face cut by an edge that exists only because we cut there. The other
// tile, or the whole picture, sees all of it.
function cutByTile(f, t) {
  var e = 0.01;
  return (
    (f.x1 <= e && t.x1 > 0.001) ||
    (f.x2 >= 1 - e && t.x2 < 0.999) ||
    (f.y1 <= e && t.y1 > 0.001) ||
    (f.y2 >= 1 - e && t.y2 < 0.999)
  );
}

function sameFace(a, b) {
  var ix = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  var iy = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  if (ix <= 0 || iy <= 0) return false;
  var small = Math.min((a.x2 - a.x1) * (a.y2 - a.y1), (b.x2 - b.x1) * (b.y2 - b.y1));
  return ix * iy > 0.4 * small;
}

/** The whole picture's faces plus the ones only a tile saw, best first. */
export function mergeTileFaces(full, tiles, perTile, max) {
  var extra = [];
  for (var i = 0; i < tiles.length; i++) {
    var fs = perTile[i] || [];
    for (var j = 0; j < fs.length; j++) {
      if (cutByTile(fs[j], tiles[i])) continue;
      var m = mapBox(fs[j], tiles[i]);
      m.tile = true;
      extra.push(m);
    }
  }
  extra.sort(function (a, b) {
    return b.confidence - a.confidence;
  });
  var out = full.slice();
  for (var k = 0; k < extra.length && out.length < max; k++) {
    var known = false;
    for (var n = 0; n < out.length && !known; n++) known = sameFace(out[n], extra[k]);
    if (!known) out.push(extra[k]);
  }
  return out;
}

// 1 = thumbnails get the closer look on the native engine; 0 = the whole
// picture only. It decides which faces are found, so what it ships at is
// a measured call (docs/engine-findings.md), not a default.
export var IMG_FACE_TILES = 0;
export function setImgFaceTiles(v) {
  IMG_FACE_TILES = v > 0 ? 1 : 0;
}
