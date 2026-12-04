const assert = require('node:assert/strict');
const { sum, average, max } = require('./stats');

assert.equal(sum([1, 2, 3]), 6);
assert.equal(average([2, 4]), 3);
assert.equal(average([]), 0);
assert.equal(max([3, 9, 1]), 9);
console.log('ok');
