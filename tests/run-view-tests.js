#!/usr/bin/env node
// Load the LuCI views with small stand-ins for the LuCI runtime and run their rendering code
// against real apmond 2.0 ubus output (tests/samples). Usage: node tests/run-view-tests.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..', 'openwrt', 'luci-app-apmond');
const VIEWS = path.join(ROOT, 'htdocs/luci-static/resources/view/apmond');
const SAMPLES = path.join(__dirname, 'samples');

function sample(f) {
	return fs.readFileSync(path.join(SAMPLES, f), 'utf8');
}

function json(f) {
	return JSON.parse(sample(f));
}

// LuCI String.prototype.format; the views use %s and %d
String.prototype.format = function() {
	let i = 0;
	const args = arguments;

	return this.replace(/%[sd]/g, function() {
		const v = args[i];

		i++;
		return String(v);
	});
};

// E() builds a plain tree: { tag, attrs, children }
function E(tag, attrs, children) {
	if (Array.isArray(attrs) || typeof attrs === 'string') {
		children = attrs;
		attrs = {};
	}
	if (children == null) {
		children = [];
	}
	if (!Array.isArray(children)) {
		children = [ children ];
	}
	return { tag: tag, attrs: attrs || {}, children: children, style: {}, firstChild: { data: '' } };
}

function text(n) {
	if (n == null || n === '') {
		return '';
	}
	if (typeof n !== 'object') {
		return String(n);
	}
	return n.children.map(text).join(' ');
}

function find(n, pred, out) {
	out = out || [];
	if (n && typeof n === 'object') {
		if (pred(n)) {
			out.push(n);
		}
		n.children.forEach(function(c) {
			find(c, pred, out);
		});
	}
	return out;
}

// the ubus answers the fake rpc gives, by method; calls are recorded
let ubus = {};
const calls = [];

const rpc = {
	declare: function(d) {
		return function() {
			const args = {};

			for (let i = 0; i < (d.params || []).length; i++) {
				args[d.params[i]] = arguments[i];
			}
			calls.push({ method: d.method, args: args });

			const r = ubus[d.method];
			if (r instanceof Error) {
				return Promise.reject(r);
			}
			if (r === undefined) {
				return Promise.reject(new Error('no answer'));
			}
			// a number is a ubus status code, as LuCI's rpc gives it: rejected with reject: true,
			// otherwise resolved with the expect default (or the code itself without expect)
			if (typeof r === 'number') {
				if (d.reject) {
					return Promise.reject(new Error('ubus code ' + r));
				}
				if (d.expect) {
					return Promise.resolve(Object.values(d.expect)[0]);
				}
				return Promise.resolve(r);
			}
			// rpc.declare's expect: unwrap the named key
			const key = Object.keys(d.expect || { '': 1 })[0];
			if (key && r && typeof r === 'object' && key in r) {
				return Promise.resolve(r[key]);
			}
			return Promise.resolve(r);
		};
	}
};

const L = {
	resolveDefault: function(p, d) {
		return Promise.resolve(p).catch(function() {
			return d;
		});
	},
	resource: function(p) {
		return '/luci-static/resources/' + p;
	},
	url: function(p) {
		return '/cgi-bin/luci/' + p;
	}
};

function loadFile(name, env) {
	const src = fs.readFileSync(path.join(VIEWS, name + '.js'), 'utf8');
	const names = Object.keys(env);

	return new Function(...names, src).apply(null, names.map(function(k) {
		return env[k];
	}));
}

function baseEnv() {
	return {
		view: { extend: (o) => o },
		baseclass: { extend: (o) => o },
		rpc: rpc,
		form: {},
		fs: {},
		ui: { createHandlerFn: (ctx, fn) => fn, addNotification: () => {} },
		poll: { add: () => {}, remove: () => {} },
		dom: { content: () => {} },
		uci: {},
		L: L,
		E: E,
		_: (s) => s
	};
}

function loadView(name, fakes) {
	const env = baseEnv();

	env.common = loadFile('common', baseEnv());
	return loadFile(name, Object.assign(env, fakes || {}));
}

let pass = 0;

function ok(msg) {
	pass++;
	console.log('PASS: ' + msg);
}

(async function() {
	const statusC = json('status_collector.json');
	const statusS = json('status_sender.json');
	const nodes = json('nodes_collector.json');
	const lost = json('nodes_lost_stale.json');
	const clients = json('clients_collector.json');
	let t;
	let v;

	// common
	const common = loadFile('common', baseEnv());
	assert.strictEqual(common.text(null), '-');
	assert.strictEqual(common.text(10), '10');
	ok('common: null (untagged VLAN) shows as -');
	assert.strictEqual(common.formatDate('Thu_Oct_29_22:19:32_GMT_2026'), 'Thu Oct 29 22:19:32 GMT 2026');
	ok('common: _date fields with spaces');
	assert.strictEqual(common.formatAge(16), '16s ago');
	assert.strictEqual(common.formatAge(400), '6m ago');
	assert.strictEqual(common.formatAge(10000), '2h ago');
	ok('common: ages as the apmond tables');
	assert.strictEqual(common.formatRates({ tx_bitrate_kbps: 6000, rx_bitrate_kbps: 390000 }), '6.0 / 390.0 Mbit/s');
	assert.strictEqual(common.formatUptime(1403778), '16d 5h');
	assert.strictEqual(common.formatUptime(14790), '4h 6m');
	assert.strictEqual(common.formatUptime(42), '42s');
	assert.strictEqual(common.stripPrefix('192.168.111.1/24'), '192.168.111.1');
	assert.strictEqual(common.formatRadio({ channel: 1, frequency_mhz: 2412, htmode: 'HE40', txpower_dbm: 20 }), '2.4 GHz ch 1 HE40, 20 dBm');
	assert.strictEqual(common.formatRadio({ channel: 36, frequency_mhz: 5180, htmode: 'HE80', txpower_dbm: 23 }), '5 GHz ch 36 HE80, 23 dBm');
	assert.strictEqual(common.formatLink(100), 'Link 100 Mbit/s');
	assert.strictEqual(common.formatLink(null), '-');
	assert.strictEqual(common.formatVxlan({ vni: 42, device: 'vxlan42' }), 'vni 42 (vxlan42)');
	assert.strictEqual(common.formatVxlan(null), '-');
	ok('common: bitrates, wired link speed and vxlan');
	assert.strictEqual(common.formatWhere(clients.clients[0]), 'eth0.1@br-lan');
	assert.strictEqual(common.formatWhere(lost.nodes[1].clients[0]), 'House-f9d1@phy0-ap0');
	ok('common: port@bridge for wired, SSID@interface for Wi-Fi');
	assert.strictEqual(common.footerText(statusC), 'luci-app-apmond 2.0.2beta, apmond 2.0.0_beta-r14 (66a4b9e)');
	assert.strictEqual(common.footerText(null), 'luci-app-apmond 2.0.2beta, apmond unknown');
	ok('common: footer with package version and build commit');
	t = text(common.collectorBanner(statusS));
	assert.ok(t.includes('Not the collector.'));
	assert.ok(t.includes('reports to the collector at fd46:cfe5:34c5:6ddd::1'));
	v = find(common.collectorBanner(statusS), (n) => n.tag === 'a');
	assert.strictEqual(v.length, 1);
	assert.strictEqual(v[0].attrs.href, 'https://[fd46:cfe5:34c5:6ddd::1]/cgi-bin/luci/admin/services/apmond/accesspoints');
	assert.strictEqual(v[0].attrs.target, '_blank');
	assert.ok(text(v[0]).includes('Go to collector'));
	t = text(common.collectorBanner(statusC));
	assert.ok(t.includes('This node is the collector.'));
	assert.strictEqual(find(common.collectorBanner(statusC), (n) => n.tag === 'a').length, 0);
	assert.strictEqual(common.collectorBanner(null), null);
	ok('common: collector banner on a sender links to the collector Access points page, small note on the collector');
	v = Object.assign({}, statusS, { collector: '192.168.8.1', collector_via: 'ipv4' });
	assert.ok(text(common.collectorBanner(v)).includes('reports to the collector at 192.168.8.1'));
	assert.strictEqual(find(common.collectorBanner(v), (n) => n.tag === 'a')[0].attrs.href, 'https://192.168.8.1/cgi-bin/luci/admin/services/apmond/accesspoints');
	v = Object.assign({}, statusS, { collector: 'fd00:1::5', collector_via: 'config' });
	assert.strictEqual(find(common.collectorBanner(v), (n) => n.tag === 'a')[0].attrs.href, 'https://[fd00:1::5]/cgi-bin/luci/admin/services/apmond/accesspoints');
	v = Object.assign({}, statusS);
	delete v.collector;
	assert.strictEqual(find(common.collectorBanner(v), (n) => n.tag === 'a')[0].attrs.href, 'https://[fd46:cfe5:34c5:6ddd::1]/cgi-bin/luci/admin/services/apmond/accesspoints');
	ok('common: banner links to the collector in use (IPv4 fallback, configured, ULA when collector is missing), in the page scheme');

	ubus = { status: statusC };
	assert.strictEqual((await common.getStatus()).role, 'collector');
	ubus = {};
	assert.strictEqual(await common.getStatus(), null);
	assert.strictEqual(await common.getNodes(), null);
	assert.strictEqual(await common.getClients(), null);
	ok('common: ubus errors give null');
	ubus = { nodes: 4, clients: 4, forget: 4 };
	assert.strictEqual(await common.getNodes(), null);
	assert.strictEqual(await common.getClients(), null);
	await assert.rejects(common.forgetNode('94:83:c4:00:00:01'));
	await assert.rejects(common.forgetClient('94:83:c4:00:00:02'));
	ok('common: a nonzero ubus status gives null for nodes and clients, and rejects forget');

	// Status
	const st = loadView('status');
	assert.deepStrictEqual(st.statusWarnings(statusC), []);
	assert.deepStrictEqual(st.statusNotes(statusC), [ 'The built-in default passphrase is in use. Set your own passphrase in Settings, the same on every node.' ]);
	ok('status: collector sample has the default passphrase note and no warnings');
	t = text(st.renderStatus(statusC));
	assert.ok(t.includes('2.0.0_beta-r14'));
	assert.ok(t.includes('3 (debug)'));
	assert.ok(t.includes('accepted: 129'));
	assert.ok(!t.includes('passphrase_warning'));
	ok('status: rendered with groups, debug level and collector counters');
	v = st.statusGroups(statusS).map((g) => g[0]);
	assert.deepStrictEqual(v, [ 'Daemon', 'Role and addresses', 'Reports' ]);
	ok('status: sender has no Collector group');
	v = Object.assign({}, statusC, { restart_needed: true, last_status: 401 });
	assert.strictEqual(st.statusWarnings(v).length, 2);
	ok('status: restart needed and rejected report are warnings');
	v = Object.assign({}, statusS, { last_status: 0 });
	assert.ok(st.statusWarnings(v).includes('No report has been sent yet.'));
	assert.ok(!st.statusWarnings(v).some((w) => w.includes('not accepted')));
	ok('status: last_status 0 on a sender is no report sent yet');
	v = Object.assign({}, statusC, { last_status: 0 });
	assert.strictEqual(st.isWarning(v, 'last_status'), false);
	v = Object.assign({}, statusS, { last_status: 401 });
	assert.strictEqual(st.isWarning(v, 'last_status'), true);
	ok('status: last_status 0 on the collector is not highlighted');
	assert.ok(text(st.renderStatus(null)).includes('Could not read'));
	ok('status: no daemon');
	t = text(st.render(statusS));
	assert.ok(t.includes('reports to the collector at fd46:cfe5:34c5:6ddd::1'));
	assert.ok(t.includes('Go to collector'));
	t = text(st.render(statusC));
	assert.ok(t.includes('This node is the collector.'));
	assert.ok(!t.includes('Go to collector'));
	ok('status: collector banner on a sender, small note on the collector');

	// Access points
	const ap = loadView('accesspoints');
	// the th texts of a table
	const heads = (tbl) => find(tbl, (n) => n.tag === 'th').map(text);
	const tables = (n) => find(n, (x) => x.tag === 'table');

	t = ap.renderData({ st: statusC, nodes: nodes.nodes });
	v = text(t);
	assert.ok(v.includes('OpenWrt-6873'));
	assert.ok(v.includes('OpenWrt-f9d1'));
	assert.ok(v.includes('192.168.10.173'));
	assert.ok(!v.includes('192.168.10.173/24'));
	assert.ok(v.includes('These nodes use the built-in default passphrase: OpenWrt-6873, OpenWrt-f9d1'));
	ok('access points: collector nodes, IPv4 without prefix');
	v = find(t, (n) => n.tag === 'a');
	assert.strictEqual(v.length, 1);
	assert.strictEqual(text(v[0]), 'LuCI');
	assert.strictEqual(v[0].attrs.title, 'fd46:cfe5:34c5:6ddd:9683:c4ff:fe2e:f9d1');
	assert.strictEqual(v[0].attrs.href, 'https://[fd46:cfe5:34c5:6ddd:9683:c4ff:fe2e:f9d1]/cgi-bin/luci/admin/services/apmond/accesspoints');
	assert.ok(text(t).includes('this node'));
	ok('access points: other node has a short LuCI link with the ULA as tooltip, own node "this node"');

	// r14 pair: VLAN on every AP, no VXLAN
	v = tables(ap.renderRadios(nodes.nodes[0].radios));
	assert.deepStrictEqual(heads(v[0]), [ 'Radio', 'SSID', 'Interface', 'VLAN' ]);
	assert.ok(text(v[0]).includes('2.4 GHz ch 1 HT20, 20 dBm'));
	ok('access points: radio table, one row per AP, VLAN shown, VXLAN hidden');
	v = common.renderClientTable(nodes.nodes[0].clients, {});
	assert.deepStrictEqual(heads(v), [ 'Client MAC', 'SSID@interface or port@bridge', 'VLAN', 'Link', 'Last seen' ]);
	ok('access points: wired-only client table: MAC, port@bridge, VLAN, link, last seen');

	// mesh portal (r16): 3 nodes, VXLAN on the trunk APs, no VLANs
	const statusM = json('status_mesh.json');
	const nodesM = json('nodes_mesh.json').nodes;
	const clientsM = json('clients_mesh.json').clients;
	t = ap.renderData({ st: statusM, nodes: nodesM });
	v = text(t);
	assert.ok(v.includes('meshnode-8ec9'));
	assert.ok(v.includes('meshnode-7a65'));
	assert.ok(v.includes('meshnode-efb0'));
	assert.ok(v.includes('16d 5h'));
	assert.ok(!v.includes('(VLAN -)'));
	ok('mesh: three nodes, short uptime, no run-on radio lines');
	v = tables(ap.renderRadios(nodesM[1].radios))[0];
	assert.deepStrictEqual(heads(v), [ 'Radio', 'SSID', 'Interface', 'VXLAN' ]);
	assert.ok(text(v).includes('5 GHz ch 36 HE80, 23 dBm'));
	assert.ok(text(v).includes('vni 47767 (vxlan69)'));
	v = tables(ap.renderRadios(nodesM[0].radios))[0];
	assert.deepStrictEqual(heads(v), [ 'Radio', 'SSID', 'Interface' ]);
	ok('mesh: radio VXLAN column only on nodes with a VXLAN AP, no VLAN column');
	v = common.renderClientTable(nodesM[0].clients, {});
	assert.deepStrictEqual(heads(v), [ 'Client MAC', 'SSID@interface or port@bridge', 'Link', 'Last seen' ]);
	assert.ok(text(v).includes('lan5@br-lan'));
	assert.ok(text(v).includes('Link 100 Mbit/s'));
	ok('mesh: wired-only client table shows MAC, port@bridge, link speed, last seen');
	v = common.renderClientTable(nodesM[1].clients, { forget: () => E('button', {}, [ 'Forget' ]) });
	assert.deepStrictEqual(heads(v), [ 'Client MAC', 'SSID@interface or port@bridge', 'VXLAN', 'Signal', 'TX / RX bitrate or link', 'RX / TX bytes', 'Connected', 'Last seen', ' ' ]);
	assert.ok(text(v).includes('-43 dBm'));
	assert.ok(text(v).includes('6.0 / 390.0 Mbit/s'));
	assert.ok(text(v).includes('stale, 5m ago'));
	assert.strictEqual(find(v, (n) => n.tag === 'tr' && n.attrs.style === 'opacity:0.5').length, 1);
	ok('mesh: stale Wi-Fi client greyed with signal, TX / RX rates and Forget');
	v = find(t, (n) => n.tag === 'div' && /border-left/.test(n.attrs.style || ''));
	assert.strictEqual(v.length, 3);
	assert.ok(v[0].attrs.style.includes('var(--background-color-low'));
	ok('mesh: each node detail is indented on a theme background');

	// lost node, stale client, Forget
	t = ap.renderData({ st: statusC, nodes: lost.nodes });
	v = find(t, (n) => n.tag === 'tr' && n.attrs.style === 'opacity:0.5');
	assert.strictEqual(v.length, 2);
	assert.ok(text(v[0]).includes('lost, 6m ago'));
	assert.ok(text(v[0]).includes('(restart needed)'));
	assert.ok(text(v[1]).includes('stale, 6m ago'));
	assert.ok(text(v[1]).includes('vni 42 (vxlan42)'));
	ok('access points: lost node and stale client greyed');
	v = find(t, (n) => n.tag === 'button' && text(n) === 'Forget');
	assert.strictEqual(v.length, 2);
	calls.length = 0;
	ubus = { forget: { removed_clients: 1 }, status: statusC, nodes: nodes };
	ap.box = E('div');
	await v[0].attrs.click();
	await v[1].attrs.click();
	assert.deepStrictEqual(calls.filter((c) => c.method === 'forget').map((c) => c.args), [
		{ node_mac: '94:83:c4:2e:f9:d1' }, { client_mac: 'aa:bb:cc:dd:ee:ff' }
	]);
	ok('access points: Forget calls ubus forget with node_mac / client_mac');
	t = ap.renderData({ st: statusS, nodes: [] });
	assert.ok(text(t).includes('Go to collector'));
	ok('access points: sender page links to the collector');

	// Clients
	const cl = loadView('clients');
	t = cl.renderData({ st: statusM, clients: clientsM });
	assert.deepStrictEqual(heads(t), [ 'Client MAC', 'Node', 'SSID@interface or port@bridge', 'VXLAN', 'Signal', 'TX / RX bitrate or link', 'RX / TX bytes', 'Connected', 'Last seen', ' ' ]);
	v = text(t);
	assert.ok(v.includes('meshnode-7a65'));
	assert.ok(v.includes('6.0 / 390.0 Mbit/s'));
	assert.ok(v.includes('Link 100 Mbit/s'));
	ok('clients: mesh list with node, empty columns hidden, Wi-Fi rates and wired link');
	v = find(t, (n) => n.tag === 'td');
	assert.strictEqual(text(v[0]), clientsM[0].client_mac);
	ok('clients: client MAC first');
	t = cl.renderData({ st: statusC, clients: clients.clients });
	assert.deepStrictEqual(heads(t), [ 'Client MAC', 'Node', 'SSID@interface or port@bridge', 'VLAN', 'Link', 'Last seen' ]);
	ok('clients: wired-only list');
	assert.ok(cl.matches(clients.clients[0], 'eth0.1'));
	assert.ok(!cl.matches(clients.clients[0], 'nomatch'));
	ok('clients: filter');
	assert.ok(text(cl.renderData({ st: statusS, clients: [] })).includes('Go to collector'));
	ok('clients: sender page links to the collector');

	// Log
	const lg = loadView('log');
	assert.ok(lg.logText(sample('read_log.txt')).includes('accepted'));
	assert.ok(lg.logText(null).includes('Could not read'));
	assert.ok(lg.logText('').includes('empty'));
	ok('log: text, missing and empty');

	// Settings: field labels, help text and empty-choice defaults
	function query(root, sel) {
		const out = [];

		function walk(n) {
			if (!n || typeof n !== 'object') {
				return;
			}
			const attrs = n.attrs || {};
			if (sel === 'li[data-value=""]' && n.tag === 'li' && attrs['data-value'] === '') {
				out.push(n);
			}
			if (sel === 'li[placeholder]' && n.tag === 'li' && Object.prototype.hasOwnProperty.call(attrs, 'placeholder')) {
				out.push(n);
			}
			if (sel === 'span.more' && n.tag === 'span' && attrs.class === 'more') {
				out.push(n);
			}
			(n.children || []).forEach(walk);
		}

		walk(root);
		return out[0] || null;
	}

	const settingsOpts = {};
	const formStub = {
		Map: function() {
			this.section = function() {
				return sectionStub;
			};
			this.render = function() {
				return Promise.resolve(E('div'));
			};
		},
		NamedSection: function() {},
		Flag: 'Flag',
		Value: 'Value',
		ListValue: { prototype: { write: function() {} } }
	};
	const sectionStub = {
		tab: function() {},
		taboption: function(tab, typ, name, title, descr) {
			const o = {
				tab: tab,
				type: typ,
				name: name,
				title: title,
				descr: descr,
				value: function() {},
				renderWidget: function() {
					let empty;
					let items;
					const node = E('div', { 'class': 'cbi-dropdown' }, []);

					/* NetworkSelect: empty choice is li[data-value=""] */
					/* DeviceSelect: sort list omits "", so bind() inserts li[placeholder] */
					if (typ === 'DeviceSelect') {
						empty = E('li', { placeholder: '', selected: '', display: 0 }, [ E('em', {}, 'unspecified') ]);
						items = [ empty, E('li', { 'data-value': 'br-lan' }, [ 'br-lan' ]) ];
					}
					else {
						empty = E('li', { 'data-value': '', selected: '', display: 0 }, [ E('em', {}, 'unspecified') ]);
						items = [ empty, E('li', { 'data-value': 'lan' }, [ 'lan' ]) ];
					}

					node.children = [
						E('ul', {}, items),
						E('span', { 'class': 'more' }, '···')
					];
					node.querySelector = function(sel) {
						return query(node, sel);
					};
					node._inst = { options: { select_placeholder: E('em', {}, 'unspecified') } };
					return node;
				}
			};

			settingsOpts[name] = o;
			return o;
		}
	};
	const settingsDom = {
		content: function(node, children) {
			node.children = Array.isArray(children) ? children : [ children ];
		},
		findClassInstance: function(node) {
			return node._inst || null;
		}
	};
	const settings = loadFile('settings', Object.assign(baseEnv(), {
		form: formStub,
		widgets: { NetworkSelect: 'NetworkSelect', DeviceSelect: 'DeviceSelect' },
		common: { footer: function() { return E('div'); } },
		dom: settingsDom,
		uci: { get: function() { return null; } }
	}));

	await settings.render();
	assert.strictEqual(settingsOpts.interface.title, 'Network interface');
	assert.strictEqual(settingsOpts.interface.descr,
		'The interface, as listed under Network → Interfaces, whose device carries the ULA addresses, the collector listener and the uplink test. Leave on default (lan) unless apmond should run on another interface.');
	assert.strictEqual(settingsOpts.netdev, undefined);
	assert.strictEqual(settingsOpts.device.title, 'Wired client bridge');
	assert.strictEqual(settingsOpts.device.descr,
		'The bridge apmond reads to list the clients plugged in by cable. Leave on default (br-lan) unless your LAN bridge has another name.');
	assert.strictEqual(settingsOpts.interface.rmempty, true);
	assert.strictEqual(settingsOpts.interface.nocreate, false);
	assert.strictEqual(settingsOpts.device.rmempty, true);
	assert.strictEqual(settingsOpts.device.nocreate, false);
	assert.strictEqual(settingsOpts.device.noaliases, true);
	ok('settings: Network interface and Wired client bridge labels and help; no netdev field');

	let node = settingsOpts.interface.renderWidget('setup', 0, null);
	assert.strictEqual(text(node.querySelector('li[data-value=""]')), 'default (lan)');
	assert.strictEqual(text(node._inst.options.select_placeholder), 'default (lan)');
	ok('settings: Network interface empty choice (li[data-value=""]) shows default (lan)');

	node = settingsOpts.device.renderWidget('setup', 0, null);
	assert.strictEqual(node.querySelector('li[data-value=""]'), null);
	assert.strictEqual(text(node.querySelector('li[placeholder]')), 'default (br-lan)');
	assert.strictEqual(text(node._inst.options.select_placeholder), 'default (br-lan)');
	ok('settings: Wired client bridge empty choice (DeviceSelect li[placeholder]) shows default (br-lan)');

	// ACL: only read_log is run
	// ACL: only read_log is run
	const acl = JSON.parse(fs.readFileSync(path.join(ROOT, 'root/usr/share/rpcd/acl.d/luci-app-apmond.json'), 'utf8'))['luci-app-apmond'];
	assert.deepStrictEqual(Object.keys(acl.read.file), [ '/usr/sbin/apmond read_log' ]);
	assert.deepStrictEqual(acl.read.ubus.apmond, [ 'status', 'nodes', 'node', 'clients' ]);
	assert.deepStrictEqual(acl.write.ubus.apmond, [ 'forget' ]);
	ok('acl: ubus reads, forget write, read_log the only command');

	console.log('\n' + pass + ' passed');
})().catch(function(e) {
	console.error('FAIL:', e);
	process.exit(1);
});
