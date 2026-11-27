const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const vue = require('vue');

function fixture() {
  const source = readFileSync(path.join(__dirname, '../src/components/ActionMenu.vue'), 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ast = ts.createSourceFile('menu.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const compiled = ts.transpileModule(ast.statements.filter(node => !ts.isImportDeclaration(node))
    .map(node => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const listeners = new Map(), unmounted = [], scope = vue.effectScope();
  class Node { constructor(inside = false) { this.inside = inside; } }
  class Element extends Node { constructor(action = false) { super(true); this.action = action; } closest() { return this.action ? this : null; } }
  const context = vm.createContext({
    ...vue, Node, Element, defineProps: () => ({}), useId: () => 'menu-fixture',
    onBeforeUnmount: callback => unmounted.push(callback),
    document: {
      addEventListener: (type, listener) => listeners.set(type, listener),
      removeEventListener: (type, listener) => { if (listeners.get(type) === listener) listeners.delete(type); },
    },
  });
  scope.run(() => vm.runInContext(`${compiled}\nthis.subject = { open, root, trigger, close, outside, keydown, focusout, selected };`, context));
  let focusCount = 0;
  context.subject.root.value = { contains: node => node.inside };
  context.subject.trigger.value = { focus: () => { focusCount++; } };
  return { ...context.subject, listeners, Node, Element, focused: () => focusCount,
    stop: () => { unmounted.forEach(callback => callback()); scope.stop(); } };
}

test('opening attaches listeners once and closing removes them', () => {
  const menu = fixture();
  try {
    assert.equal(menu.listeners.size, 0);
    menu.open.value = true;
    menu.open.value = true;
    assert.deepEqual([...menu.listeners.keys()].sort(), ['keydown', 'pointerdown']);
    menu.close();
    assert.equal(menu.listeners.size, 0);
  } finally { menu.stop(); }
});
test('an outside pointer closes the disclosure without moving focus', () => {
  const menu = fixture();
  try {
    menu.open.value = true;
    menu.outside({ target: new menu.Node(true) });
    assert.equal(menu.open.value, true);
    menu.outside({ target: new menu.Node(false) });
    assert.equal(menu.open.value, false);
    assert.equal(menu.focused(), 0);
  } finally { menu.stop(); }
});
test('Escape closes the disclosure and restores trigger focus', () => {
  const menu = fixture();
  try {
    let prevented = false;
    menu.open.value = true;
    menu.keydown({ key: 'ArrowDown', preventDefault: () => { prevented = true; } });
    assert.equal(menu.open.value, true);
    menu.keydown({ key: 'Escape', preventDefault: () => { prevented = true; } });
    assert.equal(menu.open.value, false);
    assert.equal(prevented, true);
    assert.equal(menu.focused(), 1);
  } finally { menu.stop(); }
});
test('Tab can leave the disclosure without trapping focus', () => {
  const menu = fixture();
  try {
    menu.open.value = true;
    menu.focusout({ relatedTarget: new menu.Node(true) });
    assert.equal(menu.open.value, true);
    menu.focusout({ relatedTarget: new menu.Node(false) });
    assert.equal(menu.open.value, false);
    assert.equal(menu.focused(), 0);
  } finally { menu.stop(); }
});
test('choosing an action closes the disclosure, clicking its panel does not', () => {
  const menu = fixture();
  try {
    menu.open.value = true;
    menu.selected({ target: new menu.Element(false) });
    assert.equal(menu.open.value, true);
    menu.selected({ target: new menu.Element(true) });
    assert.equal(menu.open.value, false);
  } finally { menu.stop(); }
});
test('navigation or unmount cleans up listeners while the disclosure is open', () => {
  const menu = fixture();
  menu.open.value = true;
  menu.stop();
  assert.equal(menu.listeners.size, 0);
});
