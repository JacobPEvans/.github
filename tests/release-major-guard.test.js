'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { classify } = require('../scripts/release-major-guard.js');

test('new major blocks auto-merge', () => assert.equal(classify('{"app":"1.2.3"}', '{"app":"2.0.0"}').blocked, true));
test('minor stays eligible for auto-merge', () => assert.equal(classify('{"app":"1.2.3"}', '{"app":"1.3.0"}').blocked, false));
test('patch stays eligible for auto-merge', () => assert.equal(classify('{"app":"1.2.3"}', '{"app":"1.2.4"}').blocked, false));
test('new components are first releases; a new major among components blocks auto-merge', () => {
  assert.equal(classify('{".":"0.0.0"}', '{".":"1.0.0"}').blocked, false);
  assert.equal(classify('{".":"0.9.0"}', '{".":"1.0.0"}').blocked, true);
  assert.equal(classify('{"a":"1.2.3","b":"2.0.0"}', '{"a":"1.3.0","b":"2.1.0","c":"1.0.0"}').blocked, false);
  assert.equal(classify('{"a":"1.2.3","b":"1.9.0"}', '{"a":"1.2.4","b":"2.0.0","c":"1.0.0"}').blocked, true);
});
test('unreadable manifest blocks auto-merge with a warning', () => assert.deepEqual(classify('{invalid', '{}'), { blocked: true, warning: true }));
test('manifest-free release title is compared with the newest tag', () => assert.equal(classify(null, null, 'chore: release 2.0.0', 'v1.9.0').blocked, true));
