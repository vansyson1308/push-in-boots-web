// Bit-exact trigonometry for the simulation.
//
// The ECMAScript spec lets every engine approximate Math.sin, Math.cos, Math.atan2 and
// Math.hypot in its own way, so Chrome, Safari and Firefox can disagree in the last bit. One
// bit is enough for a replayed run to drift apart. These versions use only +, -, *, / and
// Math.sqrt, which every engine computes exactly as IEEE 754 doubles, so a run replays the
// same everywhere. They are accurate to a few units in the last place, which the game cannot
// feel.

const PIO2_HI = 1.5707963267341256;      // pi/2 split in two so x - k*pi/2 stays exact (Cody-Waite)
const PIO2_LO = 6.077100506506192e-11;
const PIO2_LO2 = 2.0222662487959506e-21;
const INV_PIO2 = 0.6366197723675814;
export const PI = 3.141592653589793;

// Taylor coefficients on |r| <= pi/4, evaluated with Horner's rule
function sinPoly(r) {
  const z = r * r;
  return r + r * z * (-1 / 6 + z * (1 / 120 + z * (-1 / 5040 + z * (1 / 362880 + z * (-1 / 39916800 + z * (1 / 6227020800 + z * (-1 / 1307674368000)))))));
}
function cosPoly(r) {
  const z = r * r;
  return 1 + z * (-1 / 2 + z * (1 / 24 + z * (-1 / 720 + z * (1 / 40320 + z * (-1 / 3628800 + z * (1 / 479001600 + z * (-1 / 87178291200 + z * (1 / 20922789888000))))))));
}

function reduce(x) {
  const k = Math.round(x * INV_PIO2);
  const r = ((x - k * PIO2_HI) - k * PIO2_LO) - k * PIO2_LO2;
  return { r, q: ((k % 4) + 4) % 4 };
}

export function sin(x) {
  if (!Number.isFinite(x)) return NaN;
  const { r, q } = reduce(x);
  return q === 0 ? sinPoly(r) : q === 1 ? cosPoly(r) : q === 2 ? -sinPoly(r) : -cosPoly(r);
}

export function cos(x) {
  if (!Number.isFinite(x)) return NaN;
  const { r, q } = reduce(x);
  return q === 0 ? cosPoly(r) : q === 1 ? -sinPoly(r) : q === 2 ? -cosPoly(r) : sinPoly(r);
}

const TAN_PI_8 = 0.41421356237309503;
const PI_4 = 0.7853981633974483;
// atan on [0, 1]
function atanUnit(z) {
  let off = 0;
  if (z > TAN_PI_8) { z = (z - 1) / (z + 1); off = PI_4; }   // now |z| <= tan(pi/8)
  const z2 = z * z;
  let s = 0;
  for (let n = 23; n >= 0; n--) s = (n % 2 ? -1 : 1) / (2 * n + 1) + z2 * s;
  return off + z * s;
}

export function atan2(y, x) {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  if (x === 0 && y === 0) return (1 / x < 0 ? PI : 0) * (1 / y < 0 ? -1 : 1);
  const ax = Math.abs(x), ay = Math.abs(y);
  let a = ay <= ax ? atanUnit(ay / ax) : PI / 2 - atanUnit(ax / ay);
  if (x < 0) a = PI - a;
  return y < 0 || (y === 0 && 1 / y < 0) ? -a : a;
}

export function hypot(x, y) {
  return Math.sqrt(x * x + y * y);
}
