const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { WIDTHS, validateOrigin, allowedRequest, reducedMotionFailures, refinedMotionFailures, focusFailure, dialogFocusState } = require('../scripts/ui-upgrade-motion');

test('UI adversarial harness refuses production, foreign hosts, userinfo tricks and writes by design', () => {
  for (const route of ['/api/private-domain', '/api/high-intent', '/api/%61rchive', '/api/projects?include_archived=true']) assert.equal(allowedRequest('http://localhost:3000' + route, 'GET'), false);
  assert.equal(validateOrigin('http://user:secret@localhost:3000'), false);
  for (const url of ['http://localhost:58931', 'https://growth.leoyuan.top', 'http://localhost.example.com:3000', 'http://localhost:3000@evil.test:3000', 'https://localhost:3000']) assert.equal(validateOrigin(url), false, url);
  for (const url of ['http://localhost:3000/kpis', 'http://127.0.0.1:58941/api/kpis']) assert.equal(validateOrigin(url), true, url);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(allowedRequest('http://localhost:3000/api/kpis', method), false);
  assert.equal(allowedRequest('http://localhost:3000/api/dashboard/forecast', 'POST'), true);
  assert.equal(allowedRequest('http://localhost:58931/api/dashboard/forecast', 'POST'), false);
  assert.deepEqual(WIDTHS, [320, 390, 834, 914, 1440, 1920, 2560]);
});

test('reduced-motion detector self-proves: catches animations, comma transitions and pseudo-element scans', () => {
  const still = { animationName: 'none', animationDuration: '0s', transitionDuration: '0s' };
  const animation = { ...still, element: 'DIV::before', animationName: 'refinedReveal', animationDuration: '0.2s' };
  const transition = { ...still, transitionDuration: '0s, 120ms' };
  assert.equal(reducedMotionFailures([still]).length, 0);
  assert.deepEqual(reducedMotionFailures([still, animation, transition]), [animation, transition]);
  assert.throws(() => assert.equal(reducedMotionFailures([animation]).length, 0), /1 !== 0/);
});

test('modal focus detector self-proves without mistaking rc-dialog sentinels for lost focus', () => {
  const good = { inDialog: true, visible: true, onscreen: true, ring: true };
  assert.equal(focusFailure(good), null);
  assert.equal(focusFailure({ ...good, sentinel: true, visible: false, onscreen: false, ring: false }), null);
  assert.equal(focusFailure({ ...good, standardHiddenInput: true, ring: false }), null);
  assert.match(focusFailure({ ...good, inDialog: false }), /escaped/);
  assert.match(focusFailure({ ...good, onscreen: false }), /offscreen/);
  assert.match(focusFailure({ ...good, ring: false }), /no focus ring/);
  assert.throws(() => assert.equal(focusFailure({ ...good, inDialog: false }), null));
});

test('new motion token checker catches arbitrary duration, easing and repeated animation', () => {
  const good = { animationName: 'refinedModalIn', animationDuration: '0.32s', animationTimingFunction: 'cubic-bezier(0.22, 0.61, 0.36, 1)', animationIterationCount: '1' };
  assert.deepEqual(refinedMotionFailures([good]), []);
  for (const change of [{ animationDuration: '0.33s' }, { animationTimingFunction: 'ease-in-out' }, { animationIterationCount: 'infinite' }]) assert.equal(refinedMotionFailures([{ ...good, ...change }]).length, 1);
  assert.equal(refinedMotionFailures([{ ...good, element: 'DIV.ant-modal', animationName: 'modalEnter' }]).length, 1, 'old base animation must not restart after the refined enter finishes');
});

test('rc-dialog full-size start sentinel is recognized structurally, ordinary no-ring controls are not exempt', () => {
  const el = { tagName: 'DIV', className: '', tabIndex: 0, getBoundingClientRect: () => ({ width: 300, height: 400, left: 10, right: 310, top: 10, bottom: 410 }), parentElement: { matches: s => s === '.ant-modal[role="dialog"]' }, firstElementChild: { matches: s => s === '.ant-modal-content' } };
  const original = { document: global.document, getComputedStyle: global.getComputedStyle, innerWidth: global.innerWidth, innerHeight: global.innerHeight };
  try {
    global.document = { activeElement: el, body: {}, querySelectorAll: () => [{ getClientRects: () => [{}], contains: () => true }] };
    global.getComputedStyle = () => ({ visibility: 'visible', outlineWidth: '0px', outlineStyle: 'none', boxShadow: 'none' });
    global.innerWidth = 390; global.innerHeight = 844;
    assert.equal(focusFailure(dialogFocusState()), null);
    el.parentElement.matches = () => false;
    assert.match(focusFailure(dialogFocusState()), /no focus ring/);
  } finally {
    for (const [key, value] of Object.entries(original)) if (value === undefined) delete global[key]; else global[key] = value;
  }
});

function cssBlock(source, anchor) {
  const start = source.indexOf(anchor);
  assert.notEqual(start, -1, `missing CSS rule ${anchor}`);
  const open = source.indexOf('{', start);
  let depth = 1;
  for (let i = open + 1; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  assert.fail(`unclosed CSS rule ${anchor}`);
}

function assertModalEntryVisible(css) {
  const frames = cssBlock(css, '@keyframes refinedModalIn');
  const from = cssBlock(frames, 'from');
  const enter = cssBlock(css, '.ui-refined.ui-modal .ant-zoom-enter, .ui-refined.ui-modal .ant-zoom-appear');
  const opacity = block => [...block.matchAll(/\bopacity\s*:\s*([^;}]+)/g)].at(-1)?.[1].trim();
  assert.equal(opacity(from), '1', 'modal entering text must remain visible in the first keyframe');
  assert.equal(opacity(enter), '1', 'antd enter/appear base state must keep text visible');
  assert.match(enter, /animation-duration:\s*var\(--t-slow\)/, 'keep the approved 320ms geometry transition');
}

test('modal entry keeps text visible for LCP; old opacity-zero keyframe makes the guard red', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../frontend/src/styles/refined.css'), 'utf8');
  assertModalEntryVisible(css);
  const frames = cssBlock(css, '@keyframes refinedModalIn');
  const brokenFrames = frames.replace(/(from\s*\{\s*opacity:\s*)1\b/, (_, prefix) => `${prefix}0`);
  assert.notEqual(brokenFrames, frames, 'negative fixture must actually restore the old hidden first frame');
  assert.throws(() => assertModalEntryVisible(css.replace(frames, brokenFrames)), /remain visible/);
  const enter = cssBlock(css, '.ui-refined.ui-modal .ant-zoom-enter, .ui-refined.ui-modal .ant-zoom-appear');
  const brokenEnter = enter.replace(/opacity:\s*1\b/, 'opacity: 0');
  assert.notEqual(brokenEnter, enter);
  assert.throws(() => assertModalEntryVisible(css.replace(enter, brokenEnter)), /keep text visible/);
});
