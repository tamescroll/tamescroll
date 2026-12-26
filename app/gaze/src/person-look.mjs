// PEOPLE FIRST, THEN THEIR FACES (pictures, 2026-12-26).
//
// The face model reads the whole thumbnail squeezed into 256x256, so it
// misses small and turned faces. Reading fixed halves again
// (face-tiles.mjs) finds more, but looks everywhere, and most of what it
// added on 370 thumbnails was weak. This asks the body model who is there
// and looks closer only at the people nobody found a face on.
//
// PURE. The caller runs the models. `mergeTileFaces` joins the answers:
// a closer look can only ADD a face.
import { faceInsideIndex, personCropRegion } from './person-gate.mjs';

// Each look is one more face inference on a phone.
export var LOOKS_MAX = 4;

/** Indices of the persons that own none of these faces, surest first. */
export function facelessPersons(persons, faces) {
  var owned = {};
  for (var i = 0; i < faces.length; i++) {
    var at = faceInsideIndex(faces[i], persons);
    if (at !== -1) owned[at] = true;
  }
  var out = [];
  for (var j = 0; j < persons.length; j++) if (!owned[j]) out.push(j);
  return out.sort(function (a, b) {
    return persons[b].confidence - persons[a].confidence;
  });
}

/** Where to read the picture again, normalised. */
export function looksFor(persons, faces) {
  return facelessPersons(persons, faces)
    .slice(0, LOOKS_MAX)
    .map(function (i) {
      return personCropRegion(persons[i]);
    })
    .filter(function (r) {
      return r && r.x2 > r.x1 && r.y2 > r.y1;
    });
}

// 1 = pictures get the body model and the closer look, on the native
// engine; 0 = faces only. It decides who is found, so it ships off until
// it is measured against labels.
export var IMG_PERSON_LOOK = 0;
export function setImgPersonLook(v) {
  IMG_PERSON_LOOK = v > 0 ? 1 : 0;
}
