import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import YAML from 'yaml';
import { document, serialized } from '../scripts/build-template.mjs';

const text = readFileSync(new URL('../templates/template.yaml', import.meta.url), 'utf8');
const exported = YAML.parse(text).zabbix_export;
const template = exported.templates[0];
const rules = template.discovery_rules;
const allItems = [...template.items, ...rules.flatMap(r => r.item_prototypes)];
const find = key => allItems.find(i => i.key === key);
const code = object => object.preprocessing.find(s => s.type === 'JAVASCRIPT').parameters[0];
const run = (source, value, project) => vm.runInNewContext(
  '(function(value) {\n' + (project === undefined ? source : source.replaceAll('{#PROJECT}', project)) + '\n})(input)',
  { input: typeof value === 'string' ? value : JSON.stringify(value) }, { timeout: 1000 }
);
const fixture = file => readFileSync(new URL('./fixtures/' + file, import.meta.url), 'utf8');
const health = JSON.parse(fixture('health.json'));
// Test adapter for fixture lines only, shaped like native PROMETHEUS_TO_JSON output.
// This does not substitute for testing the native Zabbix parser during integration.
function fixtureRows() {
  return fixture('exporter.prom').split(/\r?\n/).filter(l => l && !l.startsWith('#')).map(line => {
    const [, name, labelText, value] = line.match(/^(\w+)(?:\{(.*)\})?\s+([^\s]+)$/);
    const labels = Object.fromEntries([...((labelText || '').matchAll(/(\w+)="([^"]*)"/g))].map(m => [m[1], m[2]]));
    return { name, labels, value, line_raw: line };
  });
}

test('YAML export is 8.0 and matches the reproducible generator', () => {
  assert.equal(exported.version, '8.0');
  assert.equal(text, serialized);
  assert.deepEqual(YAML.parse(text), document);
});

test('UUIDs are valid, unique and all keys are unique', () => {
  const ids = [];
  function walk(value) {
    if (!value || typeof value !== 'object') return;
    if (value.uuid) {
      assert.match(value.uuid, /^[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/);
      ids.push(value.uuid);
    }
    Object.values(value).forEach(walk);
  }
  walk(exported);
  assert.equal(new Set(ids).size, ids.length);
  const keys = [...allItems, ...rules].map(i => i.key);
  assert.equal(new Set(keys).size, keys.length);
});

test('all master items, maps, graph items and dashboard references resolve', () => {
  const keys = new Set(allItems.map(i => i.key));
  const maps = new Set(template.valuemaps.map(m => m.name));
  for (const object of [...allItems, ...rules]) {
    if (object.type === 'DEPENDENT') assert.ok(keys.has(object.master_item.key), object.key);
    if (object.valuemap) assert.ok(maps.has(object.valuemap.name));
  }
  for (const widget of template.dashboards[0].pages[0].widgets) {
    const reference = widget.fields.find(f => f.type === 'ITEM').value;
    assert.equal(reference.host, template.template);
    assert.ok(keys.has(reference.key), reference.key);
  }
  for (const rule of rules) for (const graph of rule.graph_prototypes || []) {
    for (const item of graph.graph_items) assert.ok(keys.has(item.item.key));
  }
});

test('all user macros and trigger item references are defined', () => {
  const macros = new Set(template.macros.map(m => m.macro));
  for (const macro of text.match(/\{\$[^}]+\}/g) || []) assert.ok(macros.has(macro), macro);
  const keys = new Set(allItems.map(i => i.key));
  for (const item of allItems) for (const trigger of [...(item.triggers || []), ...(item.trigger_prototypes || [])]) {
    const prefix = '/' + template.template + '/';
    assert.ok(trigger.expression.includes(prefix));
    for (const part of trigger.expression.split(prefix).slice(1)) {
      const key = part.split(/[,)]/, 1)[0];
      assert.ok(keys.has(key), key);
    }
    for (const dependency of trigger.dependencies || []) {
      assert.ok(allItems.some(i => (i.trigger_prototypes || []).some(t =>
        t.name === dependency.name && t.expression === dependency.expression)));
    }
  }
});

test('dashboard preserves the Galera layout without overlapping widgets', () => {
  const widgets = template.dashboards[0].pages[0].widgets;
  assert.equal(widgets.filter(w => w.type === 'item').length, 12);
  assert.equal(widgets.filter(w => w.type === 'graph').length, 4);
  for (let i = 0; i < widgets.length; i++) {
    const a = widgets[i];
    assert.ok(+a.x >= 0 && +a.x + +a.width <= 72);
    for (const b of widgets.slice(i + 1)) {
      assert.ok(+a.x + +a.width <= +b.x || +b.x + +b.width <= +a.x ||
        +a.y + +a.height <= +b.y || +b.y + +b.height <= +a.y, `${a.name} / ${b.name}`);
    }
  }
});

test('HTTP collection enforces TLS, status code and retains no raw history', () => {
  const http = allItems.filter(i => i.type === 'HTTP_AGENT');
  assert.equal(http.length, 2);
  for (const item of http) {
    assert.equal(item.verify_peer, 'YES');
    assert.equal(item.verify_host, 'YES');
    assert.equal(item.status_codes, '200');
    assert.equal(item.history, '0');
  }
  for (const key of ['harbor.health', 'harbor.exporter.health']) {
    assert.ok(find(key).triggers.some(t => t.expression.includes('nodata(')));
  }
  assert.equal(rules[0].enabled_lifetime_type, 'DISABLE_AFTER');
  assert.equal(rules[0].enabled_lifetime, '1h');
});

test('Prometheus preprocessing uses Zabbix native function and value encodings', () => {
  for (const item of allItems) for (const step of item.preprocessing || []) {
    if (step.type !== 'PROMETHEUS_PATTERN') continue;
    assert.equal(step.parameters.length, 3);
    assert.ok(['value', 'function'].includes(step.parameters[1]));
    assert.equal(step.parameters[2], step.parameters[1] === 'function' ? 'sum' : '');
  }
});

test('health validation accepts degradation and rejects malformed or unsafe responses', () => {
  const source = code(find('harbor.health.get'));
  assert.equal(run(source, health), JSON.stringify(health));
  const degraded = structuredClone(health);
  degraded.status = 'unhealthy';
  degraded.components[0].status = 'unhealthy';
  assert.equal(run(source, degraded), JSON.stringify(degraded));
  for (const value of ['<html>login</html>', '{}', '{"status":"healthy","components":[]}',
    { status: 'healthy', components: [{ name: 'core', status: 'unknown' }] },
    { status: 'healthy', components: [{ name: 'core"', status: 'healthy' }] },
    { status: 'healthy', components: [health.components[0], health.components[0]] }]) {
    assert.throws(() => run(source, value));
  }
});

test('health state never converts an unknown value to UP', () => {
  const source = code(find('harbor.health'));
  assert.equal(run(source, 'healthy'), 1);
  assert.equal(run(source, 'unhealthy'), 0);
  assert.throws(() => run(source, 'unknown'));
  assert.equal(run(code(find('harbor.components.unhealthy')), health), 0);
  const bad = structuredClone(health);
  bad.components[0].status = 'unhealthy';
  assert.equal(run(code(find('harbor.components.unhealthy')), bad), 1);
});

test('exporter validation detects a missing health metric and accepts both states', () => {
  const source = code(find('harbor.metrics.get'));
  const input = fixture('exporter.prom');
  assert.equal(run(source, input), input);
  assert.equal(run(source, 'harbor_health 0\n'), 'harbor_health 0\n');
  assert.throws(() => run(source, '<html>login</html>'));
  assert.throws(() => run(source, 'harbor_health 10\n'));
  assert.throws(() => run(source, '# HELP harbor_health status\n'));
});

test('project discovery deduplicates labels and supports reserved object names', () => {
  const source = code(rules[1]);
  const rows = fixtureRows().filter(r => r.name === 'harbor_project_repo_total');
  assert.deepEqual(JSON.parse(run(source, [...rows, rows[0], { labels: { project_name: 'constructor' } }])),
    ['production', 'infrastructure', 'library', 'constructor'].map(name => ({ '{#PROJECT}': name })));
  assert.deepEqual(JSON.parse(run(source, [])), []);
  assert.throws(() => run(source, [{ labels: { project_name: "unsafe'project" } }]));
});

test('quota percentage handles normal, exceeded, unlimited and zero limits', () => {
  const source = code(find('harbor.project.quota.pct["{#PROJECT}"]'));
  const rows = fixtureRows().filter(r => /^harbor_project_quota_/.test(r.name));
  assert.equal(run(source, rows, 'production'), 90);
  assert.equal(run(source, rows, 'infrastructure'), 0);
  assert.equal(run(source, rows, 'library'), 0);
  const over = structuredClone(rows);
  over[0].value = String(Number(over[1].value) * 1.25);
  assert.equal(run(source, over, 'production'), 125);
  assert.throws(() => run(source, [], 'production'));
  assert.throws(() => run(source, rows.filter(r => r.name !== 'harbor_project_quota_byte'), 'production'));
  assert.throws(() => run(source, [...rows, rows[0]], 'production'));
  const invalid = structuredClone(rows);
  invalid[0].value = 'NaN';
  assert.throws(() => run(source, invalid, 'production'));
});
