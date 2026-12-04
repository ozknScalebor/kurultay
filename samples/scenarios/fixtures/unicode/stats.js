// Small statistics helpers.
function sum(xs) {
  return xs.reduce((a, b) => a + b, 0);
}

function average(xs) {
  return sum(xs) / xs.length;
}

function max(xs) {
  return xs.length ? Math.max(...xs) : undefined;
}

module.exports = { sum, average, max };
