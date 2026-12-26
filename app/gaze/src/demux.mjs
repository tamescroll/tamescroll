// READ THE ENCODED FRAMES OUT OF WHAT YOUTUBE HANDS MEDIASOURCE.
//
// Look-ahead (lookahead.mjs) decodes the video a moment before it is
// shown. Its input is a copy of the bytes the page has already
// downloaded and already given to a SourceBuffer; this file turns those
// bytes into timed samples. Two containers, because YouTube uses two:
// WebM for VP9 and fragmented MP4 for H.264 and AV1.
//
// PURE and INCREMENTAL: push() takes whatever slice of the stream the
// page appended (YouTube splits segments anywhere) and returns the
// samples that are complete so far, in decode order:
//   { pts, key, data, config }   pts in seconds, data a Uint8Array that
// owns nothing it does not need, config the object of the last init
// segment: { codec, description, width, height, id }.
//
// Anything not understood -- encryption, an unknown sample entry, a box
// that does not add up -- sets `bad` and returns nothing more. The caller
// then uses the live path; this file never guesses at a frame.

var MAX_PENDING = 24 * 1024 * 1024;

function concat(a, b) {
  if (!a || !a.length) return b;
  var out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function hex2(n) {
  return (n < 16 ? '0' : '') + n.toString(16);
}

/** The codecs="..." part of a SourceBuffer mime, as WebCodecs wants it.
 * A bare vp9 names no profile, so it becomes profile 0, level 4.1, 8 bit
 * -- the most common stream; the bytes themselves carry the truth. */
export function codecFromMime(mime) {
  var m = /codecs\s*=\s*"?([^";]+)"?/i.exec(String(mime || ''));
  var c = m ? m[1].split(',')[0].trim() : '';
  if (/^vp9(\.0)?$/i.test(c)) return 'vp09.00.41.08';
  return c;
}

var configSeq = 1;

/** A demuxer for this mime, or null when the container is not one we read. */
export function createDemuxer(mime) {
  var m = String(mime || '').toLowerCase();
  if (m.indexOf('video/webm') === 0) return webm(codecFromMime(mime));
  if (m.indexOf('video/mp4') === 0) return mp4(codecFromMime(mime));
  return null;
}

// ---- WebM --------------------------------------------------------------

var EBML = 0x1a45dfa3;
var SEGMENT = 0x18538067;
var INFO = 0x1549a966;
var TIMECODE_SCALE = 0x2ad7b1;
var TRACKS = 0x1654ae6b;
var CLUSTER = 0x1f43b675;
var CLUSTER_TIME = 0xe7;
var SIMPLE_BLOCK = 0xa3;
var BLOCK_GROUP = 0xa0;
var BLOCK = 0xa1;
var REFERENCE = 0xfb;

// Element id (marker bits kept) or size at `p`; null when bytes run out.
function vint(b, p, keepMarker) {
  if (p >= b.length) return null;
  var first = b[p];
  var len = 1;
  var mask = 0x80;
  while (len <= 8 && !(first & mask)) {
    len++;
    mask >>= 1;
  }
  if (len > 8) return { bad: true };
  if (p + len > b.length) return null;
  var v = keepMarker ? first : first & (mask - 1);
  var allOnes = !keepMarker && v === mask - 1;
  for (var i = 1; i < len; i++) {
    if (b[p + i] !== 0xff) allOnes = false;
    v = v * 256 + b[p + i];
  }
  return { v: v, len: len, unknown: allOnes };
}

function uintBE(b, p, n) {
  var v = 0;
  for (var i = 0; i < n; i++) v = v * 256 + b[p + i];
  return v;
}

function webm(codec) {
  var pending = null;
  var skip = 0;
  var scale = 1000000; // ns per tick
  var clusterTime = null;
  var config = null;
  var self = { bad: null, push: push, reset: reset };

  function reset() {
    pending = null;
    skip = 0;
    clusterTime = null;
  }

  // Children of a fully buffered master element.
  function children(b, p, end, fn) {
    while (p < end) {
      var id = vint(b, p, true);
      if (!id || id.bad) return;
      var sz = vint(b, p + id.len, false);
      if (!sz || sz.bad) return;
      var at = p + id.len + sz.len;
      var stop = Math.min(end, at + sz.v);
      fn(id.v, at, stop);
      p = at + sz.v;
    }
  }

  function readTracks(b, p, end) {
    children(b, p, end, function (id, s, e) {
      if (id !== 0xae) return; // TrackEntry
      var t = { type: 0, priv: null, w: 0, h: 0, enc: false };
      children(b, s, e, function (cid, cs, ce) {
        if (cid === 0x83) t.type = uintBE(b, cs, ce - cs);
        else if (cid === 0x63a2) t.priv = b.slice(cs, ce);
        else if (cid === 0x6d80) {
          // ContentEncodings: compression or encryption, neither of which
          // this reads.
          t.enc = true;
        } else if (cid === 0xe0) {
          children(b, cs, ce, function (vid, vs, ve) {
            if (vid === 0xb0) t.w = uintBE(b, vs, ve - vs);
            else if (vid === 0xba) t.h = uintBE(b, vs, ve - vs);
          });
        }
      });
      if (t.type !== 1) return;
      if (t.enc) {
        self.bad = 'encoded track';
        return;
      }
      config = { id: configSeq++, codec: codec, description: null, width: t.w, height: t.h };
    });
  }

  function block(b, s, e, out, key) {
    var tn = vint(b, s, false);
    if (!tn || tn.bad) return;
    var p = s + tn.len;
    if (p + 3 > e || clusterTime === null || !config) return;
    var rel = (b[p] << 8) | b[p + 1];
    if (rel & 0x8000) rel -= 0x10000;
    var flags = b[p + 2];
    if (flags & 0x06) {
      self.bad = 'laced block';
      return;
    }
    out.push({
      pts: ((clusterTime + rel) * scale) / 1e9,
      key: key === null ? !!(flags & 0x80) : key,
      data: b.slice(p + 3, e),
      config: config,
    });
  }

  function push(bytes) {
    var out = [];
    if (self.bad) return out;
    var b = concat(pending, bytes);
    var p = 0;
    if (skip) {
      var n = Math.min(skip, b.length);
      skip -= n;
      p = n;
    }
    while (p < b.length && !self.bad) {
      var id = vint(b, p, true);
      if (!id) break;
      if (id.bad) {
        self.bad = 'webm id';
        break;
      }
      var sz = vint(b, p + id.len, false);
      if (!sz) break;
      if (sz.bad) {
        self.bad = 'webm size';
        break;
      }
      var at = p + id.len + sz.len;
      // Masters whose children are read as they arrive.
      if (id.v === SEGMENT || id.v === CLUSTER) {
        if (id.v === CLUSTER) clusterTime = null;
        p = at;
        continue;
      }
      if (sz.unknown) {
        self.bad = 'unknown size';
        break;
      }
      var end = at + sz.v;
      var wanted =
        id.v === INFO || id.v === TRACKS || id.v === CLUSTER_TIME || id.v === SIMPLE_BLOCK || id.v === BLOCK_GROUP;
      if (!wanted) {
        if (end > b.length) {
          skip = end - b.length;
          p = b.length;
        } else p = end;
        continue;
      }
      if (end > b.length) break;
      if (id.v === INFO) {
        children(b, at, end, function (cid, s, e) {
          if (cid === TIMECODE_SCALE) scale = uintBE(b, s, e - s) || 1000000;
        });
      } else if (id.v === TRACKS) readTracks(b, at, end);
      else if (id.v === CLUSTER_TIME) clusterTime = uintBE(b, at, end - at);
      else if (id.v === SIMPLE_BLOCK) block(b, at, end, out, null);
      else {
        var blk = null;
        var isKey = true;
        children(b, at, end, function (cid, s, e) {
          if (cid === BLOCK) blk = [s, e];
          else if (cid === REFERENCE) isKey = false;
        });
        if (blk) block(b, blk[0], blk[1], out, isKey);
      }
      p = end;
    }
    // A copy, so a leftover tail does not pin the whole append.
    pending = p < b.length ? b.slice(p) : null;
    if (pending && pending.length > MAX_PENDING) {
      self.bad = 'webm element too large';
      pending = null;
    }
    return out;
  }
  return self;
}

// ---- fragmented MP4 ----------------------------------------------------

function fourcc(b, p) {
  return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
}

function mp4(mimeCodec) {
  var pending = null;
  // Stream offset of pending[0]; sample offsets are relative to it.
  var base = 0;
  var skip = 0;
  var timescale = 0;
  var trackId = 0;
  // First edit's media time: Chrome's own MP4 parser shifts every sample
  // by it, so the clock here has to as well.
  var shift = 0;
  var trex = { dur: 0, size: 0, flags: 0 };
  var config = null;
  // Samples of the current moof still waiting for their bytes.
  var queue = [];
  // While an mdat's samples are outstanding, `pending` starts at the next
  // one and `mdatEnd` is the stream offset the box ends at.
  var mdatEnd = 0;
  var self = { bad: null, push: push, reset: reset };

  function reset() {
    pending = null;
    base = 0;
    skip = 0;
    queue = [];
    mdatEnd = 0;
  }

  function boxes(b, p, end, fn) {
    while (p + 8 <= end) {
      var size = uintBE(b, p, 4);
      var hdr = 8;
      if (size === 1) {
        if (p + 16 > end) return;
        size = uintBE(b, p + 8, 8);
        hdr = 16;
      } else if (size === 0) size = end - p;
      if (size < hdr || p + size > end) return;
      fn(fourcc(b, p + 4), p + hdr, p + size);
      p += size;
    }
  }

  function readEntry(b, s, e) {
    // stsd: version/flags, count, then sample entries.
    boxes(b, s + 8, e, function (type, es, ee) {
      if (config && config.fresh) return;
      if (type === 'encv') {
        self.bad = 'encrypted';
        return;
      }
      if (['avc1', 'avc3', 'av01', 'vp09'].indexOf(type) === -1) return;
      var c = {
        id: configSeq++,
        codec: mimeCodec,
        description: null,
        width: uintBE(b, es + 24, 2),
        height: uintBE(b, es + 26, 2),
        fresh: true,
      };
      boxes(b, es + 78, ee, function (ct, cs, ce) {
        if (ct === 'avcC') {
          c.description = b.slice(cs, ce);
          c.codec = type + '.' + hex2(b[cs + 1]) + hex2(b[cs + 2]) + hex2(b[cs + 3]);
        } else if (ct === 'av1C') {
          // The configOBUs only repeat what the first key frame carries,
          // so WebCodecs is not given a description for AV1.
          c.description = null;
        }
      });
      if ((type === 'avc1' || type === 'avc3') && !c.description) {
        self.bad = 'no avcC';
        return;
      }
      config = c;
    });
    if (config) config.fresh = false;
  }

  function readMoov(b, s, e) {
    boxes(b, s, e, function (type, ts, te) {
      if (type === 'mvex') {
        boxes(b, ts, te, function (t2, xs) {
          if (t2 !== 'trex') return;
          trex = { dur: uintBE(b, xs + 12, 4), size: uintBE(b, xs + 16, 4), flags: uintBE(b, xs + 20, 4) };
        });
        return;
      }
      if (type !== 'trak') return;
      var id = 0;
      var scale = 0;
      var video = false;
      var stsd = null;
      var edit = 0;
      boxes(b, ts, te, function (t2, s2, e2) {
        if (t2 === 'edts') {
          boxes(b, s2, e2, function (t3, s3) {
            if (t3 !== 'elst') return;
            var v1 = b[s3] === 1;
            var n = uintBE(b, s3 + 4, 4);
            var p3 = s3 + 8;
            for (var i = 0; i < n; i++) {
              var at = v1 ? uintBE(b, p3 + 8, 8) : uintBE(b, p3 + 4, 4);
              var empty = v1 ? at >= 18446744073709550000 : at === 0xffffffff;
              if (!empty) {
                edit = at;
                return;
              }
              p3 += v1 ? 20 : 12;
            }
          });
          return;
        }
        if (t2 === 'tkhd') id = uintBE(b, s2 + (b[s2] === 1 ? 20 : 12), 4);
        else if (t2 === 'mdia') {
          boxes(b, s2, e2, function (t3, s3, e3) {
            if (t3 === 'mdhd') scale = uintBE(b, s3 + (b[s3] === 1 ? 20 : 12), 4);
            else if (t3 === 'hdlr') video = fourcc(b, s3 + 8) === 'vide';
            else if (t3 === 'minf') {
              boxes(b, s3, e3, function (t4, s4, e4) {
                if (t4 !== 'stbl') return;
                boxes(b, s4, e4, function (t5, s5, e5) {
                  if (t5 === 'stsd') stsd = [s5, e5];
                });
              });
            }
          });
        }
      });
      if (!video || !stsd) return;
      trackId = id;
      timescale = scale;
      shift = edit;
      readEntry(b, stsd[0], stsd[1]);
    });
  }

  function readMoof(b, s, e, moofAt) {
    boxes(b, s, e, function (type, ts, te) {
      if (type !== 'traf') return;
      var hd = { id: 0, base: moofAt, dur: trex.dur, size: trex.size, flags: trex.flags };
      var time = 0;
      // The data of a run without its own offset follows the last run's.
      var cursor = null;
      boxes(b, ts, te, function (t2, s2) {
        var fl = uintBE(b, s2 + 1, 3);
        var p = s2 + 4;
        if (t2 === 'tfhd') {
          hd.id = uintBE(b, p, 4);
          p += 4;
          if (fl & 0x1) { hd.base = uintBE(b, p, 8); p += 8; }
          if (fl & 0x2) p += 4;
          if (fl & 0x8) { hd.dur = uintBE(b, p, 4); p += 4; }
          if (fl & 0x10) { hd.size = uintBE(b, p, 4); p += 4; }
          if (fl & 0x20) hd.flags = uintBE(b, p, 4);
          return;
        }
        if (t2 === 'tfdt') {
          time = b[s2] === 1 ? uintBE(b, p, 8) : uintBE(b, p, 4);
          return;
        }
        if (t2 !== 'trun') return;
        if (trackId && hd.id && hd.id !== trackId) return;
        var n = uintBE(b, p, 4);
        p += 4;
        var at = cursor === null ? hd.base : cursor;
        if (fl & 0x1) { at = hd.base + (uintBE(b, p, 4) | 0); p += 4; }
        var firstFlags = null;
        if (fl & 0x4) { firstFlags = uintBE(b, p, 4); p += 4; }
        for (var i = 0; i < n; i++) {
          var dur = hd.dur;
          var size = hd.size;
          var sf = i === 0 && firstFlags !== null ? firstFlags : hd.flags;
          var cts = 0;
          if (fl & 0x100) { dur = uintBE(b, p, 4); p += 4; }
          if (fl & 0x200) { size = uintBE(b, p, 4); p += 4; }
          if (fl & 0x400) { sf = uintBE(b, p, 4); p += 4; }
          if (fl & 0x800) { cts = uintBE(b, p, 4) | 0; p += 4; }
          queue.push({ at: at, size: size, pts: (time + cts - shift) / timescale, key: !(sf & 0x10000) });
          at += size;
          time += dur;
        }
        cursor = at;
      });
    });
  }

  // Samples whose bytes are all here. `b[0]` sits at stream offset `base`.
  function drain(b, out) {
    while (queue.length) {
      var q = queue[0];
      var s = q.at - base;
      if (s < 0) {
        self.bad = 'sample before buffer';
        return;
      }
      if (s + q.size > b.length) return;
      queue.shift();
      out.push({ pts: q.pts, key: q.key, data: b.slice(s, s + q.size), config: config });
    }
  }

  function parse(bytes) {
    var out = [];
    var b = concat(pending, bytes);
    var p = 0;
    if (skip) {
      var n = Math.min(skip, b.length);
      skip -= n;
      p = n;
    }
    // An mdat is not waited for as a whole: its samples leave as soon as
    // their own bytes have arrived.
    while (p + 8 <= b.length && !self.bad) {
      var size = uintBE(b, p, 4);
      var hdr = 8;
      if (size === 1) {
        if (p + 16 > b.length) break;
        size = uintBE(b, p + 8, 8);
        hdr = 16;
      }
      if (size < hdr) {
        self.bad = 'mp4 box size';
        break;
      }
      var type = fourcc(b, p + 4);
      if (type === 'mdat' && queue.length) {
        drain(b, out);
        if (self.bad) break;
        if (queue.length) {
          // Keep only what the next sample needs. Until the box ends the
          // stream is read by offset (push), not box by box.
          var from = Math.min(b.length, Math.max(p, queue[0].at - base));
          mdatEnd = base + p + size;
          pending = b.slice(from);
          base += from;
          return out;
        }
        if (p + size > b.length) {
          skip = p + size - b.length;
          p = b.length;
        } else p += size;
        continue;
      }
      if (type !== 'moov' && type !== 'moof') {
        if (p + size > b.length) {
          skip = p + size - b.length;
          p = b.length;
        } else p += size;
        continue;
      }
      if (p + size > b.length) break;
      if (type === 'moov') readMoov(b, p + hdr, p + size);
      else {
        if (!config || !timescale) {
          self.bad = 'moof before moov';
          break;
        }
        queue = [];
        readMoof(b, p + hdr, p + size, base + p);
      }
      p += size;
    }
    pending = p < b.length ? b.slice(p) : null;
    base += p;
    if (pending && pending.length > MAX_PENDING) {
      self.bad = 'mp4 box too large';
      pending = null;
    }
    return out;
  }

  function push(bytes) {
    if (self.bad) return [];
    if (!mdatEnd) return parse(bytes);
    var out = [];
    var b = concat(pending, bytes);
    pending = null;
    drain(b, out);
    if (self.bad) return out;
    if (queue.length) {
      var from = Math.max(0, Math.min(b.length, queue[0].at - base));
      pending = b.slice(from);
      base += from;
      if (pending.length > MAX_PENDING) {
        self.bad = 'mp4 sample too large';
        pending = null;
      }
      return out;
    }
    // The box is done: whatever follows it goes back to the box parser.
    var end = mdatEnd - base;
    mdatEnd = 0;
    if (end >= b.length) {
      skip = end - b.length;
      base += b.length;
      return out;
    }
    base += end;
    return out.concat(parse(b.slice(end)));
  }
  return self;
}
