// TWO WAYS A THUMBNAIL COULD FLICKER FOREVER, measured 2026-12-26 on the
// old Redmi: one channel avatar on a results page went back to covered 44
// to 61 times in a minute.
//
// 1. THE RESTORE FED ITSELF. The CORS preflight puts a failed image back
//    by writing its src again. That write is a src mutation, so the image
//    was re-tagged, preflighted again, failed again and restored again.
//    A url that failed on an element is now remembered for that element.
//
// 2. A PAGE WRITING THE SAME URL BACK threw away a finished verdict and
//    covered the picture again, although nothing on it had changed.
//
// Only a SETTLED verdict survives a rewrite. An element that is still
// covered goes through the normal re-check, so nothing here can leave a
// picture uncovered that had not already been judged at this exact url.
export function createSrcRewrite() {
  var refused = new WeakMap();
  var judged = new WeakMap();
  return {
    noteRefused: function (img, src) {
      refused.set(img, src);
    },
    mayPreflight: function (img, src) {
      return refused.get(img) !== src;
    },
    // Called when the element is queued for judging at this src.
    noteQueued: function (img) {
      judged.set(img, img.src);
    },
    // `seen` and `covered` are the caller's own live state.
    isNoop: function (img, seen, covered) {
      return !!seen && !covered && !!img.src && judged.get(img) === img.src;
    },
  };
}
