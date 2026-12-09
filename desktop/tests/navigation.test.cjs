'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { catalog } = require('../main/commands.cjs');
const { commandGroups, getMenu, menuIds } = require('../src/navigation.ts');

const commands = Object.values(catalog);
const commandsIn = (menuId, query) => commandGroups(menuId, commands, query).flatMap(group => group.commands);

test('the four menus give each of the 44 CLI commands exactly one home', () => {
  assert.deepEqual(menuIds.map(id => getMenu(id).label), ['학생', '물품', '운영', '설정']);
  const mapped = menuIds.flatMap(id => commandsIn(id).map(command => command.key));
  assert.equal(mapped.length, 44);
  assert.deepEqual(mapped.sort(), Object.keys(catalog).sort());
});

test('every menu opens on an assigned task and advanced commands are searchable', () => {
  for (const id of menuIds) {
    const menu = getMenu(id);
    assert(menu.first === menu.page?.key || commandsIn(id).some(command => command.key === menu.first));
  }
  assert.equal(getMenu('operations').page.key, 'guide');
  assert.equal(getMenu('settings').page.key, 'updates');
  assert.equal(commandsIn('students')[0].key, 'list');
  assert.equal(commandsIn('operations', 'doctor')[0].key, 'doctor');
  assert(commandsIn('students', '고급').every(command => command.advanced));
  assert(commandsIn('students', '고급').length > 0);
  assert.deepEqual(commandsIn('students', '학년도').map(command => command.key), ['sync']);
  assert.deepEqual(commandsIn('students', ' 명단 ').map(command => command.key), ['sync']);
  assert.equal(commandsIn('settings', 'RULES-ROLLBACK')[0].advanced, true);
  assert.equal(commandsIn('items', 'inventory-init')[0].advanced, true);
});
