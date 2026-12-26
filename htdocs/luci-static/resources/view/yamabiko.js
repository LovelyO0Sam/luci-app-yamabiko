'use strict';
'require view';
'require form';
'require rpc';
'require fs';
'require ui';
'require uci';
'require dom';

var callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name' ],
	expect: { '': {} }
});

/* Core stdout/stderr go to syslog via procd (stdout/stderr 1 in the init
   script); read them back through ubus log and filter to yamabiko. */
var callLogRead = rpc.declare({
	object: 'log',
	method: 'read',
	params: [ 'lines', 'stream', 'oneshot' ],
	expect: { log: [] }
});

function renderLogPanel(serviceData) {
	var inst = serviceData && serviceData.yamabiko && serviceData.yamabiko.instances;
	var sel = E('select', { 'class': 'cbi-input-select', 'style': 'width:auto' }, [
		E('option', { 'value': 'all' }, [ _('全部实例（核心日志）') ]),
		E('option', { 'value': 'update' }, [ _('核心更新日志') ])
	]);
	if (inst) for (var k in inst) if (inst[k].pid)
		sel.appendChild(E('option', { 'value': String(inst[k].pid) },
			[ _('实例 %s (PID %d)').format(k, inst[k].pid) ]));
	var auto = E('input', { 'type': 'checkbox' });
	var pre = E('pre', {
		'style': 'white-space:pre-wrap;word-break:break-all;height:420px;overflow:auto;' +
			'font-family:monospace;font-size:12px;line-height:1.45'
	}, [ _('加载中…') ]);
	var timer = null;

	function show(text) {
		pre.textContent = text || _('（暂无日志）');
		pre.scrollTop = pre.scrollHeight;
	}
	function refresh() {
		if (sel.value === 'update') {
			fs.read('/tmp/yamabiko-update.log').then(show).catch(function() {
				show(_('（暂无更新日志，还没运行过核心更新）'));
			});
			return;
		}
		callLogRead(2000, false, true).then(function(entries) {
			var pid = sel.value !== 'all' ? '[' + sel.value + ']' : null;
			var lines = (entries || []).filter(function(e) {
				var src = String(e.source || ''), msg = String(e.msg || '');
				if (src.indexOf('yamabiko') < 0 && msg.indexOf('yamabiko') < 0)
					return false;
				return !pid || src.indexOf(pid) >= 0;
			}).slice(-200).map(function(e) {
				var t = new Date((e.time || 0) * 1000);
				var hh = ('0' + t.getHours()).slice(-2), mm = ('0' + t.getMinutes()).slice(-2),
				    ss = ('0' + t.getSeconds()).slice(-2);
				return hh + ':' + mm + ':' + ss + ' ' + (e.source || '') + ': ' + (e.msg || '');
			});
			show(lines.join('\n'));
		}).catch(function(err) { show(String(err)); });
	}
	sel.addEventListener('change', refresh);
	auto.addEventListener('change', function() {
		if (timer) { window.clearInterval(timer); timer = null; }
		if (auto.checked) {
			refresh();
			timer = window.setInterval(function() {
				if (!document.contains(pre)) {
					window.clearInterval(timer); timer = null; return;
				}
				refresh();
			}, 5000);
		}
	});
	window.setTimeout(refresh, 0);
	return E('div', { 'class': 'cbi-value' }, [
		E('label', { 'class': 'cbi-value-title' }, [ _('日志') ]),
		E('div', { 'class': 'cbi-value-field' }, [
			E('div', { 'style': 'display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:6px' }, [
				sel,
				E('button', { 'class': 'btn cbi-button-action', 'click': refresh }, [ _('刷新') ]),
				E('label', { 'style': 'display:inline-flex;gap:4px;align-items:center' },
					[ auto, _('自动刷新（5 秒）') ])
			]),
			pre,
			E('div', { 'class': 'cbi-value-description' }, [
				_('核心日志来自系统日志（procd 转发 stdout/stderr），最近 200 行；多实例按 PID 过滤，重启后 PID 变化请选「全部实例」。排查连接问题（如 faketcp 不通）时，先在实例「高级」页签打开「详细日志」并重启实例，再回来刷新看握手/报错。日志可能含服务器地址，仅在本页显示。')
			])
		])
	]);
}

function serviceAction(action) {
	return fs.exec('/etc/init.d/yamabiko', [ action ]).then(function(res) {
		if (res.code !== 0)
			ui.addNotification(null, E('p', _('yamabiko %s failed (code %d): %s').format(action, res.code, res.stderr || res.stdout || '')), 'danger');
		else
			ui.addNotification(null, E('p', _('yamabiko %s done.').format(action)), 'info');
	}).catch(function(err) {
		ui.addNotification(null, E('p', String(err)), 'danger');
	});
}

function showOutput(title, text) {
	ui.showModal(title, [
		E('pre', { 'style': 'white-space:pre-wrap;max-height:50vh;overflow:auto' }, text || ''),
		E('div', { 'class': 'right' }, [
			E('button', {
				'class': 'btn',
				'click': ui.hideModal
			}, [ _('关闭') ])
		])
	]);
}

function checkCore() {
	ui.showModal(_('检查核心更新…'), [ E('p', _('通过所选 SOCKS 端口询问 GitHub…')) ]);
	return fs.exec('/usr/libexec/yamabiko-update', [ 'check' ]).then(function(res) {
		showOutput(_('核心更新检查'), (res.stdout || '') + (res.stderr || ''));
	}).catch(function(err) {
		showOutput(_('核心更新检查'), String(err));
	});
}

function updateCore() {
	/* Do not let a hung fs.exec XHR swallow a started update: race a 5s
	   timeout, and on timeout/error go straight to log polling. */
	var started = fs.exec('/usr/libexec/yamabiko-update', [ 'start' ]);
	var timeout = new Promise(function(resolve) {
		window.setTimeout(function() { resolve({ stdout: _('更新已启动（启动请求超时，改为轮询日志）…') }); }, 5000);
	});
	return Promise.race([ started, timeout ]).catch(function() {
		return { stdout: _('更新可能已启动，轮询日志…') };
	}).then(function(res) {
		var tries = 0;
		ui.showModal(_('更新核心…'), [ E('pre', { 'id': 'yamabiko-update-log', 'style': 'white-space:pre-wrap;max-height:50vh;overflow:auto' }, res.stdout || '') ]);
		var timer = window.setInterval(function() {
			tries++;
			fs.read('/tmp/yamabiko-update.log').then(function(log) {
				var el = document.getElementById('yamabiko-update-log');
				if (el)
					el.textContent = log;
				var m = log.match(/^EXIT:(\d+)/m);
				if (m || tries > 240) { /* 240 x 2s = 8min > download cap */
					window.clearInterval(timer);
					if (m && m[1] === '0') {
						window.setTimeout(function() { location.reload(); }, 2500);
					} else if (el) {
						el.textContent = log + '\n' + (m ? _('更新失败，日志如上；旧核心未被替换（或已回滚）。') : _('等待超时，更新可能仍在后台进行，稍后刷新页面看核心版本。'));
					}
				}
			}).catch(function() {
				if (tries > 240)
					window.clearInterval(timer);
			});
		}, 2000);
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			callServiceList('yamabiko').catch(function() { return {}; }),
			uci.load('yamabiko').catch(function() { return null; }),
			fs.exec('/usr/bin/yamabiko', [ '-version' ]).then(function(res) {
				return (res.stdout || '').trim();
			}).catch(function() { return ''; })
		]);
	},

	render: function(data) {
		var serviceData = data[0], coreVersion = data[2];
		var m, s, o;

		m = new form.Map('yamabiko', _('Yamabiko'),
			_('tsubasa 客户端，仅 SOCKS5 / HTTP 代理模式。路由器上不建 TUN、不改路由、不改 DNS，路由器自己不走隧道。' +
			  '下面每个实例是一个 SOCKS/HTTP 端口 + 一套独立的服务器设置，家里电脑连哪个端口就走哪个服务器。' +
			  'SOCKS 模式只认 exits（name=host:port）+ 每实例一个密码，上游暂不支持 nodes / 订阅。'));

		/* ---- status + core update ---- */
		s = m.section(form.NamedSection, 'main', 'yamabiko', _('状态与核心'));
		s.addremove = false;

		o = s.option(form.DummyValue, '_status', _('服务状态'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			var inst = serviceData && serviceData.yamabiko && serviceData.yamabiko.instances;
			var running = [];
			if (inst) for (var k in inst) if (inst[k].running) running.push(k + (inst[k].pid ? ' (PID ' + inst[k].pid + ')' : ''));
			return running.length
				? '<span style="color:green"><strong>' + _('运行中') + '</strong></span> ' + running.join(', ')
				: '<span style="color:red"><strong>' + _('未运行') + '</strong></span>';
		};

		o = s.option(form.DummyValue, '_core', _('核心版本'));
		o.cfgvalue = function() { return coreVersion || _('未知'); };

		o = s.option(form.ListValue, 'update_via', _('通过哪个实例下载更新'),
			_('核心更新器用这个实例的 SOCKS 端口去连 GitHub。'));
		o.value('', _('第一个启用的实例'));
		(uci.sections('yamabiko', 'instance') || []).forEach(function(sec) {
			if (sec.name)
				o.value(sec.name, sec.name + (sec.socks_port ? ' (:' + sec.socks_port + ')' : ''));
		});
		o.rmempty = true;

		o = s.option(form.Button, '_check_core', _('检查核心更新'));
		o.inputstyle = 'action';
		o.onclick = function() { return checkCore(); };

		o = s.option(form.Button, '_update_core', _('立即更新核心'),
			_('通过上面的 SOCKS 端口下载最新 yamabiko release，校验 SHA256 后替换 /usr/bin/yamabiko（旧核心留 .bak）并重启服务。需要 curl + ca-bundle。'));
		o.inputstyle = 'apply';
		o.onclick = function() { return updateCore(); };

		o = s.option(form.Button, '_restart', _('重启全部实例'));
		o.inputstyle = 'apply';
		o.onclick = function() { return serviceAction('restart').then(function() { window.setTimeout(function(){ location.reload(); }, 1500); }); };

		o = s.option(form.Button, '_stop', _('停止全部实例'));
		o.inputstyle = 'reset';
		o.onclick = function() { return serviceAction('stop').then(function() { window.setTimeout(function(){ location.reload(); }, 1000); }); };

		/* ---- instances: add button + table, edit in modal with tabs ---- */
		s = m.section(form.GridSection, 'instance', _('实例（每个一个 SOCKS 端口）'),
			_('点「添加实例」新增一个端口/服务器。新实例会自动继承第一个实例的设置，监听端口和隧道内地址自动递增，只需改名字、exits 和密码。'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.addbtntitle = _('添加实例…');

		// New instance inherits the first instance's settings (transport, look,
		// FEC, listen address, ...), with listen port and inner address
		// incremented, so only name / exits / password need filling in.
		s.handleAdd = function(ev) {
			var existing = uci.sections('yamabiko', 'instance') || [];
			var section_id = this.map.data.add('yamabiko', 'instance');
			var tpl = existing.length ? existing[0] : null;
			var maxPort = 0, maxInner = 1, innerBase = null, inner6 = null, maxInner6 = 1;
			existing.forEach(function(sec) {
				var p = parseInt(sec.socks_port, 10);
				if (p > maxPort) maxPort = p;
				var parts = String(sec.inner_addr || '').split(',');
				var m = (parts[0] || '').trim().match(/^(\d+\.\d+\.\d+)\.(\d+)\/(\d+)$/);
				if (m) {
					innerBase = m[1] + '.';
					if (parseInt(m[2], 10) > maxInner) maxInner = parseInt(m[2], 10);
				}
				var m6 = (parts[1] || '').trim().match(/^([0-9a-fA-F:]*::)([0-9a-fA-F]+)\/(\d+)$/);
				if (m6) {
					inner6 = m6[1];
					var v6 = parseInt(m6[2], 16);
					if (v6 > maxInner6) maxInner6 = v6;
				}
			});
			var copy = [ 'socks_listen', 'transport',
				'look', 'look_name', 'paths', 'mtu', 'max_rate', 'keepalive',
				'hop', 'dns', 'route_ipv6', 'report', 'autotune', 'policy', 'calibrate', 'reorder', 'conn_window', 'reorder_hold', 'reorder_depth', 'fec_enabled', 'fec_gen', 'fec_min', 'fec_target',
				'fec_harq', 'obfs_enabled', 'obfs_prefix', 'streams_tcp',
				'streams_udp', 'streams_http3', 'control_enabled', 'verbose',
				'socks_allow', 'socks_no_key' ];
			if (tpl) copy.forEach(function(k) {
				if (tpl[k] != null && tpl[k] !== '')
					uci.set('yamabiko', section_id, k, tpl[k]);
			});
			uci.set('yamabiko', section_id, 'enabled', '1');
			uci.set('yamabiko', section_id, 'socks_port', String(maxPort ? maxPort + 1 : 1080));
			if (innerBase) {
				var ia = innerBase + (maxInner + 1) + '/24';
				if (inner6)
					ia += ',' + inner6 + (maxInner6 + 1).toString(16) + '/64';
				uci.set('yamabiko', section_id, 'inner_addr', ia);
			} else if (tpl && tpl.inner_addr) {
				// cannot auto-increment: keep template value; the duplicate
				// inner_addr check in the init script will warn on conflict
				uci.set('yamabiko', section_id, 'inner_addr', tpl.inner_addr);
			}
			var mapNode = this.getPreviousModalMap ? this.getPreviousModalMap() : null;
			var prevMap = mapNode ? dom.findClassInstance(mapNode) : this.map;
			prevMap.addedSection = section_id;
			return this.renderMoreOptionsModal(section_id);
		};

		s.tab('basic', _('基本'));
		s.tab('socks', _('SOCKS 入站'));
		s.tab('transport', _('传输'));
		s.tab('fec', _('FEC / obfs / streams'));
		s.tab('advanced', _('高级'));

		o = s.taboption('basic', form.Value, 'name', _('名字'));
		o.placeholder = 'hk';
		o.rmempty = false;

		o = s.taboption('basic', form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.rmempty = false;
		o.editable = true;

		o = s.taboption('basic', form.DynamicList, 'exit', _('Exits'),
			_('一行一个 name=host:port，如 hk=hk.example.com:15300。服务器开了端口范围（tsubasa-tun -listen :15300-15307）时这里填起始端口即可，yamabiko 会自动在范围内试其它端口（端口跳跃），paths 是最多同时承载流量的路径数。本实例所有 exits 共用下面的密码/传输/FEC/obfs，故障自动切换到下一个。'));
		o.placeholder = 'hk=hk.example.com:15300';
		o.rmempty = false;
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			var mm = value.match(/^([A-Za-z0-9_-]+)=(.+):([0-9]+)$/);
			if (!mm)
				return _('出口格式必须是 name=host:port，如 hk=hk.example.com:15300');
			var all = this.formvalue(section_id) || [];
			var names = (Array.isArray(all) ? all : [ all ]).map(function(v) {
				var x = String(v).match(/^([A-Za-z0-9_-]+)=/);
				return x ? x[1] : null;
			}).filter(Boolean);
			if (names.filter(function(n) { return n === mm[1]; }).length > 1)
				return _('出口名 "%s" 重复：每个出口名字必须不同。').format(mm[1]);
			return true;
		};

		o = s.taboption('basic', form.Value, 'active', _('当前出口'),
			_('启动时用的出口名，空 = 第一个。'));
		o.rmempty = true;

		o = s.taboption('basic', form.Value, 'password', _('密码'),
			_('与服务器端 TSUBASA_PASSWORD 一致。'));
		o.password = true;
		o.rmempty = false;

		o = s.taboption('basic', form.Value, 'inner_addr', _('隧道内地址'),
			_('本实例在隧道内的地址（只是用户态协议栈，不建 TUN）。服务器用 -multi 时每个实例必须不同，如 10.9.0.2/24、10.9.0.3/24；新增实例会自动递增。' +
			  'IPv6 走隧道时写双栈：IPv4,IPv6，如 10.77.0.2/24,fd77::2/64（须在服务器 -tun-addr 的 IPv6 网段内，如服务器 10.77.0.1/24,fd77::1/64），并把下面「IPv6 模式」设为 tunnel。'));
		o.default = '10.9.0.2/24';
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			var parts = String(value).split(',').map(function(x) { return x.trim(); });
			if (parts.length > 2 || !/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(parts[0]))
				return _('隧道内地址格式：IPv4 CIDR，或双栈 IPv4,IPv6，如 10.77.0.2/24,fd77::2/64');
			if (parts.length == 2 && !/^[0-9a-fA-F:]+\/\d+$/.test(parts[1]))
				return _('第二个地址必须是 IPv6 CIDR，如 fd77::2/64');
			return true;
		};

		o = s.taboption('basic', form.ListValue, 'route_ipv6', _('IPv6 模式'),
			_('block（上游默认）：拒绝 IPv6，应用回退 IPv4；direct：IPv6 不走隧道直连；tunnel：IPv6 走隧道（隧道内地址须写双栈，服务器须开 IPv6 网关，如 -tun-addr 10.77.0.1/24,fd77::1/64）。SOCKS 模式下 tunnel 才让代理的 IPv6 目标经隧道出去。'));
		o.value('block', _('block：拒绝 IPv6（默认）'));
		o.value('direct', _('direct：IPv6 直连不走隧道'));
		o.value('tunnel', _('tunnel：IPv6 走隧道'));
		o.default = 'block';

		o = s.taboption('socks', form.Value, 'socks_listen', _('监听地址'),
			_('0.0.0.0 = 所有接口（上游仍只接受路由器所在私网，WAN 入站默认被防火墙拒绝）。填路由器 LAN 地址则只绑内网。'));
		o.datatype = 'ipaddr';
		o.default = '0.0.0.0';

		o = s.taboption('socks', form.Value, 'socks_port', _('监听端口'),
			_('SOCKS5（含 UDP ASSOCIATE）和 HTTP CONNECT 共用此端口。各实例必须不同，新增时自动递增。'));
		o.datatype = 'port';
		o.default = '1080';

		o = s.taboption('socks', form.DynamicList, 'socks_allow', _('额外允许网段'),
			_('路由器所在私网之外的网段，如 Tailscale 的 100.64.0.0/10。超出私网范围必须配下面的设备 key。'));
		o.datatype = 'cidr';
		o.rmempty = true;

		o = s.taboption('socks', form.DynamicList, 'socks_no_key', _('免 key 设备'),
			_('即使设了设备 key 也不用 key 的内网地址（电视、游戏机）。'));
		o.datatype = 'ipaddr';
		o.rmempty = true;

		o = s.taboption('socks', form.DynamicList, 'key', _('设备 key（可选）'),
			_('一行一个 name=yb_...。只要设了 key，其它内网设备就要把它当代理密码（用户名随便）。' +
			  '生成：路由器上 yamabiko -config /var/etc/yamabiko.toml -new-key pc，再把打印的 key 抄到这里。'));
		o.placeholder = 'pc=yb_...';
		o.rmempty = true;

		o = s.taboption('transport', form.ListValue, 'transport', _('传输'),
			_('312.25 起没有 tcp/auto 传输（旧配置里的 tcp/auto 按 udp 运行）；UDP 不通时用 faketcp-auto：UDP 与 Fake-TCP 混跑，哪条交付多用哪条。'));
		o.value('udp', _('UDP（默认）'));
		o.value('faketcp', _('Fake-TCP（TCP 头，Linux）'));
		o.value('faketcp-auto', _('Fake-TCP auto：UDP + Fake-TCP 混跑'));
		o.default = 'udp';

		o = s.taboption('transport', form.ListValue, 'look', _('线路外观 look'),
			_('替代 obfs，二选一。312.25 起服务器不用再设 -look / -look-site，客户端选什么服务器就应答什么；连旧服务器（<312.25）时服务器仍须带对应的 -look / -look-site。'));
		o.value('none', _('无（用 obfs）'));
		o.value('quic', _('QUIC / HTTP-3 外观（UDP）'));
		o.value('tls', _('TLS 外观（fake-TCP / TCP）'));
		o.default = 'none';

		o = s.taboption('transport', form.Value, 'look_name', _('look 站点名'));
		o.placeholder = 'www.example.org';
		o.depends('look', 'quic');
		o.depends('look', 'tls');
		o.rmempty = true;

		o = s.taboption('transport', form.Value, 'paths', _('路径数 paths'),
			_('到服务器的并行路径数。312.25 起 Fake-TCP / Fake-TCP auto 也支持多路径，所有传输都按填写值生效。服务器监听端口范围时，yamabiko 会在范围内多开一条试探路径，自动把流量切到丢包更少的端口。丢包长途线路建议 4。留空 = 上游默认 1。'));
		o.datatype = 'range(1,16)';
		o.placeholder = '4';
		o.rmempty = true;

		o = s.taboption('transport', form.Value, 'mtu', _('线路 MTU'));
		o.datatype = 'range(576,9000)';
		o.default = '1452';

		o = s.taboption('transport', form.Value, 'max_rate', _('上传限速 max-rate'),
			_('客户端 max-rate：本端往服务器方向（你的上传）的速率上限，如 70M。空 = 不限。下载方向由服务器的 -max-rate 控制，两边各管一个方向：如服务器 -max-rate 70M 限你的下载，这里填 70M 限你的上传。'));
		o.placeholder = '70M';
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			if (!/^\d+(\.\d+)?[KMGkmg]?$/.test(String(value).trim()))
				return _('限速格式如 70M、30M、1G（空 = 不限）');
			return true;
		};
		o.rmempty = true;

		o = s.taboption('transport', form.Value, 'keepalive', _('保活 keepalive'));
		o.default = '15s';

		o = s.taboption('transport', form.Value, 'hop', _('端口跳跃 hop'),
			_('每隔这么久在空闲时换新源端口重建会话，如 15m。空 = 上游默认（选了 look 时 15m，没选 look 时永不）；填 0 = 永不。'));
		o.placeholder = '15m';
		o.rmempty = true;

		o = s.taboption('transport', form.Value, 'report', _('路径记分卡间隔 report'),
			_('每隔这么久把各路径的到达/丢包记分卡写进日志（同时开启路径测量）。如 1h；空 = 上游默认关闭。注意：这不是选路反馈间隔，填 2s 只会刷日志。'));
		o.placeholder = '1h';
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			if (!/^(\d+(\.\d+)?(ns|us|µs|ms|s|m|h))+$/.test(String(value).trim()))
				return _('时长格式如 1h、30m（空 = 上游默认关闭）');
			return true;
		};
		o.rmempty = true;

		o = s.taboption('transport', form.Value, 'autotune', _('obfs 前缀自调 autotune'),
			_('每隔这么久在真实线路上试两种 obfs 前缀（none/tls），保留丢包更少的，如 30m。空 = 关闭。选了 look 时无 obfs，此项无意义。'));
		o.placeholder = '30m';
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			if (!/^(\d+(\.\d+)?(ns|us|µs|ms|s|m|h))+$/.test(String(value).trim()))
				return _('时长格式如 30m、1h（空 = 关闭）');
			return true;
		};
		o.rmempty = true;

		o = s.taboption('transport', form.ListValue, 'policy', _('包长策略 policy'),
			_('避开线路丢包长度窗口的方式：auto 自动（默认）；padup 把包填充到窗口之上；split 把包拆到窗口之下。'));
		o.value('auto', _('auto：自动（默认）'));
		o.value('padup', _('padup：填充避开丢包窗口'));
		o.value('split', _('split：拆分避开丢包窗口'));
		o.default = 'auto';

		o = s.taboption('transport', form.Flag, 'calibrate', _('自校准 calibrate'),
			_('自动探测线路的丢包长度窗口并避开（上游默认开）。'));
		o.default = '1';

		o = s.taboption('transport', form.Flag, 'reorder', _('重排整理 reorder'),
			_('把乱序到达的包重新排序再交给内层连接，避免内层 TCP 误判丢包重传（上游默认开，接收端本地生效，不需要服务器配合）。'));
		o.default = '1';

		o = s.taboption('transport', form.Value, 'conn_window', _('下载窗口 conn-window'),
			_('下载可领先应用读取的总量，单连接最多占一半，如 128M。空 = 上游默认 32M。服务端 -conn-window 调大后，客户端也要对应调大才吃得满。'));
		o.placeholder = '128M';
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			if (!/^\d+(\.\d+)?[KMGkmg]?$/.test(String(value).trim()))
				return _('窗口格式如 128M、32M（空 = 上游默认 32M）');
			return true;
		};
		o.rmempty = true;

		o = s.taboption('transport', form.Value, 'reorder_hold', _('重排等待 reorder-hold'),
			_('缺包时等多久再放弃并放行后面的包，如 20ms。空 = 上游默认 40ms。调小降延迟但 FEC 修复可能赶不上；须大于 FEC flush（25ms）量级时修复才来得及，20ms 是激进值。'));
		o.placeholder = '20ms';
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			if (!/^(\d+(\.\d+)?(ns|us|µs|ms|s|m|h))+$/.test(String(value).trim()))
				return _('时长格式如 20ms、40ms（空 = 上游默认 40ms）');
			return true;
		};
		o.rmempty = true;

		o = s.taboption('transport', form.Value, 'reorder_depth', _('重排深度 reorder-depth'),
			_('缺包后最多扣住多少个后续包。空 = 上游默认 256。'));
		o.datatype = 'range(16,4096)';
		o.placeholder = '256';
		o.rmempty = true;

		o = s.taboption('transport', form.Value, 'dns', _('隧道 DNS'),
			_('代理远程解析域名时，通过隧道询问的 DNS。'));
		o.datatype = 'ip4addr';
		o.default = '1.1.1.1';

		o = s.taboption('fec', form.Flag, 'fec_enabled', _('启用 FEC'),
			_('两端都要开（服务器 -fec）。'));
		o.default = '1';
		o = s.taboption('fec', form.Value, 'fec_gen', _('FEC 组大小'));
		o.datatype = 'range(2,64)';
		o.default = '16';
		o.depends('fec_enabled', '1');
		o = s.taboption('fec', form.Value, 'fec_min', _('FEC 最小冗余'),
			_('每组至少发几个修复包，不管线路丢不丢。312.25 上游默认 0；填 1 在不丢包时也白发一份（游戏流量翻倍）。已有实例的值不自动改。'));
		o.datatype = 'range(0,16)';
		o.default = '0';
		o.depends('fec_enabled', '1');
		o = s.taboption('fec', form.Value, 'fec_target', _('FEC 残余丢包目标'));
		o.default = '0.001';
		o.depends('fec_enabled', '1');
		o = s.taboption('fec', form.Flag, 'fec_harq', _('FEC HARQ'));
		o.default = '1';
		o.depends('fec_enabled', '1');

		o = s.taboption('fec', form.Flag, 'obfs_enabled', _('启用 obfs'),
			_('与 look 二选一：选了 look 时强制关闭。312.25 起服务器不用再设 -obfs，客户端开/关服务器都应答；连旧服务器（<312.25）时必须与服务器 -obfs 一致。obfs 和 look 都关时包长相一眼可辨，不建议。已有实例的值不自动改。'));
		o.default = '1';
		o = s.taboption('fec', form.ListValue, 'obfs_prefix', _('obfs 前缀'));
		o.value('tls', 'tls');
		o.value('none', 'none');
		o.default = 'tls';
		o.depends('obfs_enabled', '1');

		o = s.taboption('fec', form.Flag, 'streams_tcp', _('TCP 走 streams'),
			_('需要服务器 -streams；不可用时退回隧道内包转发。'));
		o.default = '1';
		o = s.taboption('fec', form.Flag, 'streams_udp', _('UDP 走 stream 数据报'),
			_('312.25 两端都新时值得开：游戏/通话丢包更少、更准时；服务器较旧时保持关（丢了不重问）。'));
		o.default = '0';
		o = s.taboption('fec', form.Flag, 'streams_http3', _('放行 HTTP/3 streams.http3'),
			_('关（默认）：浏览器被告知没有 HTTP/3，改走 TCP streams，通常更快。开：HTTP/3 按 UDP 方式通过。'));
		o.default = '0';

		o = s.taboption('advanced', form.Flag, 'control_enabled', _('本地控制 API'),
			_('只监听 127.0.0.1（/status、/switch、/logs）。'));
		o.default = '1';
		o = s.taboption('advanced', form.Value, 'control_port', _('控制端口'),
			_('空 = 9301 + 实例序号。'));
		o.datatype = 'port';
		o.depends('control_enabled', '1');
		o.rmempty = true;
		o = s.taboption('advanced', form.Flag, 'verbose', _('详细日志'));
		o.default = '0';

		// Table shows only these columns; they stay editable in the modal too
		// (modalonly null = both). All other options are modal-only.
		var tableCols = { name: 1, enabled: 1, exit: 1, socks_listen: 1, socks_port: 1, transport: 1 };
		s.children.forEach(function(opt) {
			if (!tableCols[opt.option])
				opt.modalonly = true;
		});

		/* ---- log viewer ---- */
		s = m.section(form.NamedSection, 'main', 'yamabiko', _('日志'));
		s.addremove = false;
		o = s.option(form.DummyValue, '_log');
		o.render = function() { return renderLogPanel(serviceData); };

		return m.render();
	}
});
