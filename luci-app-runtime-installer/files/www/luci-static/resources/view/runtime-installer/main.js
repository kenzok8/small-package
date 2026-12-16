'use strict';
'require view';
'require fs';

// 阶段代码 -> 中文（在渲染时再过一遍 _()，模块加载时不调用翻译函数）
var STAGE_LABEL = {
	prep: '准备', download: '下载', verify: '校验', extract: '解压',
	toolchain: '安装工具链', config: '配置', link: '建立软链',
	done: '完成', skip: '跳过', fail: '失败', stop: '已停止'
};

var COMPS = [
	{ name: 'python', title: 'Python',        size: '165 MB', desc: 'CPython 独立构建 + pip，已配阿里源', sel: 'python' },
	{ name: 'nodejs', title: 'Node.js',       size: '232 MB', desc: 'musl 原生构建 + npm，已配 npmmirror', sel: 'nodejs' },
	{ name: 'go',     title: 'Go',            ver: '1.27.4',  size: '277 MB', desc: 'GOPATH 与编译缓存落盘，已配 goproxy.cn' },
	{ name: 'rust',   title: 'Rust',          ver: 'stable',  size: '810 MB', desc: 'rustup + musl 工具链，自包含链接器' },
	{ name: 'zig',    title: 'Zig',           ver: '0.17.1',  size: '475 MB', desc: '自带 C 编译器，可替代 gcc' },
	{ name: 'java',   title: 'Java',          size: '',       desc: '', sel: 'java' },
	{ name: 'deno',   title: 'Deno',           size: '',       sel: 'deno',
		desc: '官方 glibc 构建 + 内置兼容层（musl 系统可直接跑 TS / WebAPI）' },
	{ name: 'bun',    title: 'Bun',            size: '',       sel: 'bun',
		desc: 'musl 原生构建，含 bun / bunx，全局缓存落盘' },
	{ name: 'luajit', title: 'LuaJIT',         size: '',       sel: 'luajit',
		desc: '2.1 分支 JIT（OpenWrt 官方构建），二进制内置，无需下载' },
	{ name: 'php',    title: 'PHP',            size: '',       sel: 'php',
		desc: '静态 CLI 构建，含 openssl / curl / mbstring / PDO 等常用扩展' }
];

return view.extend({

	state: {
		disks: [],
		status: null,
		path: '',
		poll: null
	},

	execJSON: function(cmd, args) {
		return fs.exec(cmd, args || []).then(function(res) {
			var out = (res && res.stdout) ? res.stdout.trim() : '';
			try {
				return JSON.parse(out);
			} catch (e) {
				return { ok: false, raw: out, error: '返回内容不是有效 JSON' };
			}
		}).catch(function(e) {
			return { ok: false, error: String(e && e.message ? e.message : e) };
		});
	},

	load: function() {
		return Promise.all([
			this.execJSON('/usr/libexec/runtime-installer/detect.sh'),
			this.execJSON('/usr/libexec/runtime-installer/status.sh'),
			this.execJSON('/usr/libexec/runtime-installer/log.sh')
		]);
	},

	fmtGB: function(mb) {
		if (!mb) return '0';
		if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
		return mb + ' MB';
	},

	// 所选版本信息：python / nodejs / java
	selInfo: function(status, comp) {
		var s = (status && status.sel && status.sel[comp]) || {};
		var key = s.sel || s.def || '';
		var opts = s.opts || [];
		var m = opts.filter(function(x) { return x.v === key; })[0] || {};
		return {
			key: key, ver: m.ver || '', size: m.size || 0, vnd: m.vnd || '',
			def: s.def || '', opts: opts
		};
	},

	selTitle: function(comp, info) {
		if (comp === 'java') return 'JDK ' + info.key + ' LTS';
		if (comp === 'luajit') return 'v' + (info.ver || '');
		return info.ver || '';
	},

	selDesc: function(comp, info, c) {
		if (comp === 'java')
			return ((info.vnd || 'OpenJDK') + _(' musl 构建') + '（JDK ' + info.key + ' LTS）');
		// 8.6 上游还没有静态构建，用的是 Alpine musl 构建 + 随包依赖库
		if (comp === 'php' && info.key === '86')
			return _('Alpine musl 构建 + 随包依赖库（上游暂无静态版）');
		return c.desc;
	},

	// 行体积：所选版本的下载/占用体积 + 当前占用 + 版本不一致提示
	selSizeLine: function(comp, info, st) {
		var line = (comp === 'java' ? _('下载约') : _('占用约')) + ' ' + ((info && info.size) || 0) + ' MB';
		if (st && st.installed && st.size && st.size !== '0')
			line += '　·　' + _('当前') + ' ' + st.size;
		if (st && st.installed && info && info.ver && st.version && st.version !== info.ver)
			line += '　·　' + _('与所选版本不同，点「开始安装」会替换');
		return line;
	},

	// 下拉框选项文字
	selOptionLabel: function(comp, x, def) {
		var tail = (x.v === def) ? _('（默认）') : '';
		if (comp === 'java') return 'JDK ' + x.v + (x.v === def ? _('（最新）') : '');
		if (comp === 'nodejs') return x.v + '（' + x.ver + '）' + tail;
		if (comp === 'deno') return x.ver + tail;
		if (comp === 'bun') return (parseInt(x.v, 10) / 10).toFixed(1) + '.x（' + x.ver + '）' + tail;
		if (comp === 'luajit') return 'v' + x.ver + tail;
		if (comp === 'php') return (x.v.charAt(0) + '.' + x.v.charAt(1)) + '（' + x.ver + '）' + tail;
		return x.ver + tail;
	},

	render: function(data) {
		var detect = data[0] || {}, status = data[1] || {}, log = data[2] || {};
		var self = this;
		this.state.disks = detect.disks || [];
		this.state.status = status;

		var disks = this.state.disks;
		var def = detect.current || detect.default || (disks.length ? disks[0].path : '');
		this.state.path = (def ? (def + '/dev-env') : '');

		var opts = disks.map(function(d) {
			var name = d.rootfs ? (_('系统分区') + ' ' + d.path) : d.path;
			var label = name + '  ·  可用 ' + self.fmtGB(d.avail_mb) + ' / ' + self.fmtGB(d.total_mb)
				+ ' (' + d.fstype + ')';
			if (d.recommended) label += '  ← 剩余最多';
			return E('option', { value: d.path, selected: (d.path === def) ? 'selected' : null }, label);
		});

		var rows = COMPS.map(function(c) {
			var st = (status.comps || []).find(function(x) { return x.name === c.name; }) || {};
			var si = c.sel ? self.selInfo(status, c.sel) : null;
			var verTxt = c.sel ? self.selTitle(c.sel, si) : c.ver;
			var descTxt = c.sel ? self.selDesc(c.sel, si, c) : c.desc;
			var sizeTxt = c.sel
				? self.selSizeLine(c.sel, si, st)
				: (_('占用约') + ' ' + c.size);
			if (!c.sel && st.installed && st.size && st.size !== '0')
				sizeTxt += '　·　' + _('当前') + ' ' + st.size;

			var tag = st.installed
				? E('span', { 'class': 're-badge re-ok' }, _('已安装') + ' ' + (st.version || ''))
				: E('span', { 'class': 're-badge' }, _('未安装'));

			var descLine = E('div', { 'class': 're-desc-line' }, c.sel ? [
				E('div', { 'class': 're-desc', id: 're-desc-' + c.name }, descTxt),
				E('select', {
					'class': 're-select re-sel',
					id: 're-sel-' + c.name,
					'data-comp': c.sel,
					title: _('选择要安装的版本（aarch64 / x86_64 均有 musl 原生构建）')
				}, si.opts.map(function(x) {
					return E('option', {
						value: x.v,
						selected: (x.v === si.key) ? 'selected' : null
					}, self.selOptionLabel(c.sel, x, si.def));
				}))
			] : [
				E('div', { 'class': 're-desc' }, descTxt)
			]);

			return E('label', { 'class': 're-row', 'data-comp': c.name }, [
				// 默认全部不勾选：运行时动辄上百 MB，由用户按需勾选，避免误点「开始安装」批量下载
				E('input', { type: 'checkbox', 'data-comp': c.name }),
				E('div', { 'class': 're-row-main' }, [
					E('div', { 'class': 're-row-title' }, [
						E('b', {}, c.title),
						E('span', { 'class': 're-ver', id: 're-ver-' + c.name }, verTxt),
						tag
					]),
					descLine,
					E('div', { 'class': 're-size', id: 're-size-' + c.name }, sizeTxt)
				]),
				E('div', { 'class': 're-prog', 'data-comp': c.name }, [
					E('div', { 'class': 're-pbar', id: 're-pb-' + c.name }, [
						E('i', { id: 're-pi-' + c.name, style: 'width:0' })
					]),
					E('div', { 'class': 're-pdesc', id: 're-pd-' + c.name }, '')
				]),
				E('button', {
					'class': 're-btn re-btn-danger re-uninst',
					'data-comp': c.name,
					disabled: st.installed ? null : 'disabled'
				}, _('卸载'))
			]);
		});

		var root = E('div', { 'class': 're-page', id: 're-root' }, [
			E('style', {}, this.css()),
			E('div', { 'class': 're-h1' }, _('运行环境安装器')),
			E('p', { 'class': 're-intro' },
				_('把常用开发运行时安装到指定磁盘，自动完成镜像配置、缓存目录与 PATH 设置，安装过程无需人工干预。')),

			E('div', { 'class': 're-card' }, [
				E('div', { 'class': 're-card-title' }, _('安装位置')),
				E('select', { 'class': 're-select', id: 're-disk' }, opts),
				E('div', { 'class': 're-hint', id: 're-target' },
					this.state.path ? (_('将安装到') + ' ' + this.state.path) : _('未检测到可用磁盘')),
				E('div', { 'class': 're-hint' },
					_('默认选择剩余空间最多的磁盘。每个运行时独占子目录，卸载应用时可保留。')),

				E('div', { 'class': 're-card-title', style: 'margin-top:16px' }, _('下载源（可选）')),
				E('input', {
					'class': 're-input',
					id: 're-mirror',
					value: status.mirror || '',
					placeholder: 'https://gitee.com/用户名/仓库/releases/download/v1'
				}),
				E('div', { 'class': 're-hint' },
					_('留空则使用内置源并自动择优重试。填入镜像根地址（如自建 Gitee / NAS 仓库）后优先从该地址下载，SHA256 仍按内置值校验，校验不过会自动退回官方源。'))
			]),

			E('div', { 'class': 're-card' }, [
				E('div', { 'class': 're-card-head' }, [
					E('div', { 'class': 're-card-title' }, _('选择运行时')),
					E('div', { 'class': 're-head-btns' }, [
						E('button', { 'class': 're-btn re-btn-mini', id: 're-check-all' }, _('全选')),
						E('button', { 'class': 're-btn re-btn-mini', id: 're-check-none' }, _('全不选'))
					])
				]),
				E('div', { 'class': 're-rows' }, rows)
			]),

			E('div', { 'class': 're-card' }, [
				E('div', { 'class': 're-card-title' }, _('已安装组件处理')),
				E('div', { 'class': 're-mode' }, [
					E('label', { 'class': 're-radio' }, [
						E('input', {
							type: 'radio', name: 're-mode', value: 'skip',
							checked: (status.mode === 'overwrite') ? null : 'checked'
						}),
						E('span', {}, _('跳过已安装（保留现有数据，推荐）'))
					]),
					E('label', { 'class': 're-radio' }, [
						E('input', {
							type: 'radio', name: 're-mode', value: 'overwrite',
							checked: (status.mode === 'overwrite') ? 'checked' : null
						}),
						E('span', {}, _('覆盖重装（删除旧目录后重新安装）'))
					])
				]),
				E('div', { 'class': 're-hint' },
					_('覆盖重装会先删除对应组件目录（Python 的 pip 包、Go 模块缓存、cargo 与 zig 缓存一并清空）再重新下载，仅对该组件生效。Python / Node.js / Java 切换版本时会自动替换旧版本目录。'))
			]),

			E('div', { 'class': 're-actions' }, [
				E('button', { 'class': 're-btn', id: 're-install' }, _('开始安装')),
				E('button', {
					'class': 're-btn',
					id: 're-stop',
					disabled: log.running ? null : 'disabled',
					title: _('结束当前安装任务，已装完的组件保留')
				}, _('停止安装')),
				E('button', { 'class': 're-btn', id: 're-refresh' }, _('刷新状态')),
				E('span', { 'class': 're-hint re-mode-tip', id: 're-mode-tip' }, this.modeTip(status.mode)),
				E('span', { 'class': 're-hint', id: 're-msg' }, '')
			]),

			E('div', { 'class': 're-card', id: 're-logbox', style: log.text ? '' : 'display:none' }, [
				E('div', { 'class': 're-card-head' }, [
					E('div', { 'class': 're-card-title' }, _('安装进度')),
					E('div', { 'class': 're-ovpct', id: 're-ov-pct' }, '')
				]),
				E('div', { 'class': 're-pbar re-pbar-lg', id: 're-ov-wrap' }, [
					E('i', { id: 're-ov-bar', style: 'width:0' })
				]),
				E('div', { 'class': 're-ovtext', id: 're-ov-text' }, ''),
				E('pre', { 'class': 're-log', id: 're-log' }, log.text || '')
			]),

			E('div', { 'class': 're-foot' }, [
				E('button', { 'class': 're-btn re-btn-danger', id: 're-remove-app' }, _('移除本应用')),
				E('span', { 'class': 're-author' }, [
					E('a', {
						href: 'https://github.com/HWYWL/runtime-env',
						target: '_blank',
						rel: 'noreferrer'
					}, 'GitHub'),
					'　·　',
					_('作者') + ' 一叶秋枫　·　v1.0.19'
				])
			])
		]);

		window.setTimeout(function() {
			self.bind();
			// 打开页面时先按上次的状态回填一遍进度（安装中会继续轮询刷新）
			if (log.running || log.text) self.applyProgress(log);
			if (log.running) {
				self.showLog(true);
				self.startPoll();
			}
		}, 0);

		return root;
	},

	css: function() {
		return [
			'#re-root{box-sizing:border-box;max-width:1000px;margin:0 0 18px;padding:18px 18px 26px;',
			'background:#f4f6f9;color:#1f2328;font-size:14px;line-height:1.5;',
			'font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;',
			'-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}',
			'#re-root *{box-sizing:border-box}'
			,'#re-root{color-scheme:light}',
			'#re-root .re-h1{font-size:20px;font-weight:700;line-height:1.35;margin:0 0 8px;color:#1f2328;letter-spacing:.2px}',
			'#re-root .re-intro{font-size:13px;color:#5b6572;margin:0 0 16px;line-height:1.6}',
			'#re-root .re-card{background:#ffffff;border:1px solid #e6eaf0;border-radius:10px;',
			'padding:14px 16px;margin:0 0 14px;box-shadow:0 1px 2px rgba(15,23,42,.03)}',
			'#re-root .re-card-title{font-size:14px;font-weight:600;color:#1f2328;margin:0 0 10px;line-height:1.5}',
			'#re-root .re-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 10px}',
			'#re-root .re-card-head .re-card-title{margin:0}',
			'#re-root .re-head-btns{display:flex;gap:8px;flex-shrink:0}',
			'#re-root .re-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;',
			'margin:0;padding:5px 13px;background:#ffffff;border:1px solid #e6eaf0;border-radius:9px;',
			'color:#1f2328;font-family:inherit;font-size:13px;font-weight:550;line-height:1.6;',
			'cursor:pointer;white-space:nowrap;box-shadow:0 1px 2px rgba(15,23,42,.03);',
			'text-decoration:none;text-transform:none;appearance:none;-webkit-appearance:none;min-height:0}',
			'#re-root .re-btn:hover{background:#f7f9fc;border-color:#d8dee8}',
			'#re-root .re-btn:active{background:#eef2f7}',
			'#re-root .re-btn:focus{outline:none}',
			'#re-root .re-btn:focus-visible{outline:2px solid rgba(31,111,235,.45);outline-offset:1px;border-color:#1f6feb}',
			'#re-root .re-btn:disabled{opacity:.45;cursor:not-allowed;box-shadow:none}',
			'#re-root .re-btn:disabled:hover{background:#ffffff;border-color:#e6eaf0}',
			'#re-root .re-btn-mini{padding:2px 10px;font-size:12px;font-weight:500;border-radius:8px}',
			'#re-root .re-btn-danger{background:#ffebec;border-color:rgba(217,48,54,.24);color:#cf222e}',
			'#re-root .re-btn-danger:hover{background:#ffe0e2;border-color:rgba(217,48,54,.4)}',
			'#re-root .re-btn-danger:disabled:hover{background:#ffebec;border-color:rgba(217,48,54,.24)}',
			'#re-root .re-input,#re-root .re-select{width:100%;max-width:100%;height:34px;',
			'background:#ffffff;border:1px solid #e6eaf0;border-radius:9px;padding:0 10px;',
			'color:#1f2328;font-family:inherit;font-size:13px;line-height:1.5;min-height:0;',
			'box-shadow:0 1px 2px rgba(15,23,42,.03);outline:none;appearance:none;-webkit-appearance:none}',
			'#re-root .re-input::placeholder{color:#9aa4b2}',
			'#re-root .re-select{background-image:url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22 fill=%22none%22 stroke=%22%236a7482%22 stroke-width=%221.6%22 stroke-linecap=%22round%22%3E%3Cpath d=%22M4.2 6.4L8 10.2L11.8 6.4%22/%3E%3C/svg%3E");',
			'background-repeat:no-repeat;background-position:right 9px center;background-size:14px;',
			'padding-right:30px;cursor:pointer}',
			'#re-root .re-select.re-sel{width:auto;min-width:152px;display:inline-block;height:30px;min-height:0;',
			'font-size:12.5px;padding:0 26px 0 9px;border-radius:8px;background-position:right 8px center;margin:0;min-height:0}',
			'#re-root #re-disk{width:100%;max-width:100%;display:block}',
			'#re-root #re-mirror{width:100%;max-width:100%;display:block}',
			'#re-root .re-input:focus,#re-root .re-select:focus{border-color:#1f6feb;',
			'box-shadow:0 0 0 3px rgba(31,111,235,.12)}',
			'#re-root input[type=checkbox],#re-root input[type=radio]{appearance:none;-webkit-appearance:none;',
			'width:16px;height:16px;margin:2px 0 0;padding:0;border:1.5px solid #aab5c4;border-radius:4px;',
			'background-color:#ffffff;background-repeat:no-repeat;background-position:center;background-size:11px 11px;',
			'box-shadow:none;transform:none;position:relative;vertical-align:middle;flex:0 0 auto;cursor:pointer;',
			'transition:background-color .15s ease,border-color .15s ease}',
			'#re-root input[type=checkbox]:hover,#re-root input[type=radio]:hover{border-color:#9fabbd}',
			'#re-root input[type=checkbox]:checked,#re-root input[type=radio]:checked{background-color:#1f6feb;border-color:#1f6feb}',
			'#re-root input[type=checkbox]:checked{background-image:url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22 fill=%22none%22 stroke=%22%23ffffff%22 stroke-width=%222.2%22 stroke-linecap=%22round%22 stroke-linejoin=%22round%22%3E%3Cpath d=%22M3.4 8.5l3.1 3.1 6.1-6.5%22/%3E%3C/svg%3E")}',
			'#re-root input[type=radio]{border-radius:50%}',
			'#re-root input[type=radio]:checked{background-image:radial-gradient(circle at center,#ffffff 0 3.2px,transparent 3.6px)}',
			'#re-root input[type=checkbox]:focus-visible,#re-root input[type=radio]:focus-visible{outline:2px solid rgba(31,111,235,.45);outline-offset:1px}',
			/* 25.x 主题（maofan 等）用 ::before/::after 伪装勾选框，这里彻底屏蔽，改用上面的自绘样式 */
			'#re-root input[type=checkbox]::before,#re-root input[type=checkbox]::after,',
			'#re-root input[type=radio]::before,#re-root input[type=radio]::after{content:none!important;display:none!important;',
			'width:0!important;height:0!important;border:0!important;background:none!important;',
			'box-shadow:none!important;mask:none!important;-webkit-mask:none!important}',
			'#re-root .re-hint{font-size:12.5px;color:#6a7482;margin-top:8px;line-height:1.55}',
			'#re-root .re-row{display:flex;align-items:flex-start;flex-wrap:wrap;gap:12px;',
			'padding:11px 2px;border-top:1px solid #eef1f5;cursor:pointer;font-weight:400}',
			'#re-root .re-row:first-child{border-top:0}',
			'#re-root .re-row-main{flex:1 1 300px;min-width:0}',
			'#re-root .re-row-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
			'#re-root .re-row-title b{font-size:14px;font-weight:600;color:#1f2328}',
			'#re-root .re-ver{font-size:12.5px;color:#6a7482;font-variant-numeric:tabular-nums}',
			'#re-root .re-desc-line{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
			'#re-root .re-desc{font-size:12.5px;color:#5b6572;margin-top:4px;line-height:1.5}',
			'#re-root .re-size{font-size:12px;color:#8792a2;margin-top:3px;font-variant-numeric:tabular-nums}',
			'#re-root .re-badge{font-size:11px;font-weight:500;padding:1px 7px;border-radius:10px;',
			'background:#eef1f5;color:#6a7482;line-height:1.7;white-space:nowrap}',
			'#re-root .re-badge.re-ok{background:rgba(46,160,67,.14);color:#2ea043}',
			'#re-root .re-uninst{flex:0 0 auto;margin-left:auto;align-self:flex-start}',
			'#re-root .re-prog{flex:1 1 210px;min-width:150px;max-width:430px;padding-top:6px}',
			'#re-root .re-pbar{position:relative;height:8px;border-radius:6px;background:#e6eaf0;overflow:hidden}',
			'#re-root .re-pbar>i{display:block;height:100%;width:0;border-radius:6px;background:#2ea05a;transition:width .4s ease}',
			'#re-root .re-pbar.re-ok>i{background:#2ea05a}',
			'#re-root .re-pbar.re-err>i{background:#cf222e}',
			'#re-root .re-pbar.re-stop>i{background:#8a9199}',
			'#re-root .re-pbar.re-indet>i{width:38%!important;animation:re-slide 1.4s ease-in-out infinite}',
			'@keyframes re-slide{0%{margin-left:-38%}100%{margin-left:100%}}',
			'#re-root .re-pbar-lg{height:12px;margin:0}',
			'#re-root .re-pdesc{font-size:11.5px;color:#8792a2;margin-top:6px;line-height:1.45;word-break:break-word}'
			,'#re-root .re-pdesc:empty{display:none}'
			,'#re-root .re-select option{background:#ffffff;color:#1f2328}',
			'#re-root .re-ovpct{font-size:13px;font-weight:600;color:#1f2328;font-variant-numeric:tabular-nums}',
			'#re-root .re-ovtext{font-size:12.5px;color:#5b6572;margin:9px 0 10px;line-height:1.5;word-break:break-word}',
			'#re-root .re-actions{display:flex;align-items:center;gap:10px;margin:2px 0 16px;flex-wrap:wrap}',
			'#re-root .re-mode-tip{color:#6a7482}',
			'#re-root .re-mode{display:flex;gap:22px;flex-wrap:wrap;margin:2px 0 6px}',
			'#re-root .re-radio{display:flex;align-items:center;gap:7px;cursor:pointer;font-size:13.5px;color:#1f2328}',
			'#re-root .re-log{max-height:340px;overflow:auto;margin:0;padding:10px 12px;border-radius:8px;',
			'background:#f6f8fa;border:1px solid #e6eaf0;color:#24292f;font-size:12px;line-height:1.55;',
			'white-space:pre-wrap;word-break:break-all;',
			'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono",monospace}',
			'#re-root .re-foot{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:18px;',
			'padding-top:14px;border-top:1px dashed #dfe4ec}',
			'#re-root .re-author{margin-left:auto;font-size:12.5px;color:#8792a2}',
			'#re-root .re-author a{color:#1f6feb;text-decoration:none}',
			'#re-root .re-author a:hover{text-decoration:underline}'
		].join('');
	},
	diskValue: function() {
		var el = document.getElementById('re-disk');
		return el ? el.value : '';
	},

	setMsg: function(txt, bad) {
		var el = document.getElementById('re-msg');
		if (!el) return;
		el.textContent = txt || '';
		el.style.color = bad ? '#cf222e' : '';
	},

	showLog: function(show) {
		var box = document.getElementById('re-logbox');
		if (box) box.style.display = show ? '' : 'none';
	},

	toggleAll: function(on) {
		document.querySelectorAll('input[type=checkbox][data-comp]').forEach(function(c) {
			c.checked = on;
		});
		this.setMsg(on ? _('已勾选全部运行时') : _('已取消全部勾选'));
	},

	bind: function() {
		var self = this;

		var sel = document.getElementById('re-disk');
		if (sel) {
			sel.addEventListener('change', function() {
				var p = self.diskValue();
				self.state.path = p ? p + '/dev-env' : '';
				var t = document.getElementById('re-target');
				if (t) t.textContent = p ? (_('将安装到') + ' ' + self.state.path) : _('未检测到可用磁盘');
			});
		}

		var ca = document.getElementById('re-check-all');
		if (ca) ca.addEventListener('click', function(ev) {
			ev.preventDefault();
			self.toggleAll(true);
		});

		var cn = document.getElementById('re-check-none');
		if (cn) cn.addEventListener('click', function(ev) {
			ev.preventDefault();
			self.toggleAll(false);
		});

		var btn = document.getElementById('re-install');
		if (btn) btn.addEventListener('click', function() { self.doInstall(); });

		var stp = document.getElementById('re-stop');
		if (stp) stp.addEventListener('click', function() { self.doStop(); });

		document.querySelectorAll('input[name=re-mode]').forEach(function(r) {
			r.addEventListener('change', function() { self.updateModeTip(); });
		});

		var rf = document.getElementById('re-refresh');
		if (rf) rf.addEventListener('click', function() { self.refresh(); });

		document.querySelectorAll('.re-uninst').forEach(function(b) {
			b.addEventListener('click', function(ev) {
				ev.preventDefault();
				ev.stopPropagation();
				self.doUninstall(b.getAttribute('data-comp'));
			});
		});

		// 行外层是 <label>，点下拉框不能再触发行勾选
		document.querySelectorAll('.re-sel').forEach(function(selEl) {
			['click', 'mousedown', 'mouseup'].forEach(function(evt) {
				selEl.addEventListener(evt, function(ev) { ev.stopPropagation(); });
			});
			selEl.addEventListener('change', function() {
				self.saveVer(selEl.getAttribute('data-comp'), selEl.value);
			});
		});

		var mi = document.getElementById('re-mirror');
		if (mi) {
			mi.addEventListener('change', function() { self.saveMirror(); });
			mi.addEventListener('blur', function() { self.saveMirror(); });
		}

		var rm = document.getElementById('re-remove-app');
		if (rm) rm.addEventListener('click', function() { self.doRemoveApp(); });
	},

	selected: function() {
		var out = [];
		document.querySelectorAll('input[type=checkbox][data-comp]').forEach(function(c) {
			if (c.checked) out.push(c.getAttribute('data-comp'));
		});
		return out;
	},

	mode: function() {
		var el = document.querySelector('input[name=re-mode]:checked');
		return el ? el.value : 'skip';
	},

	// 「开始安装」旁显示本次会采用的策略，避免误点覆盖
	modeTip: function(m) {
		var mode = m || this.mode();
		return (mode === 'overwrite')
			? _('当前策略：覆盖重装（删除旧目录后重新下载）')
			: _('当前策略：跳过已安装（只补缺失的组件）');
	},

	updateModeTip: function() {
		var el = document.getElementById('re-mode-tip');
		if (el) el.textContent = this.modeTip();
	},

	saveMirror: function() {
		var self = this;
		var el = document.getElementById('re-mirror');
		if (!el) return;
		var v = (el.value || '').trim();
		if (el.getAttribute('data-saved') === v) return;
		fs.exec('/usr/libexec/runtime-installer/setmirror.sh', [v || 'clear']).then(function(res) {
			var r = {};
			try { r = JSON.parse((res.stdout || '').trim()); } catch (e) {}
			if (r.ok === false) {
				self.setMsg(r.msg || _('下载源保存失败'), true);
				return;
			}
			el.setAttribute('data-saved', v);
			self.setMsg(v ? (_('下载源已设为') + ' ' + r.mirror) : _('已恢复默认下载源（自动择优）'));
		}).catch(function(e) {
			self.setMsg(_('下载源保存失败：') + e, true);
		});
	},

	saveVer: function(comp, v) {
		var self = this;
		fs.exec('/usr/libexec/runtime-installer/setver.sh', [comp, v]).then(function(res) {
			var r = {};
			try { r = JSON.parse((res.stdout || '').trim()); } catch (e) {}
			if (r.ok === false) {
				self.setMsg(r.msg || _('版本保存失败'), true);
				return;
			}
			// 同步本地状态，后续渲染与提示用新选择
			var s = ((self.state.status || {}).sel || {})[comp];
			if (s) s.sel = r.v || v;

			var info = self.selInfo(self.state.status, comp);
			var title = self.selTitle(comp, info);
			var rowComp = COMPS.filter(function(c) { return c.sel === comp; })[0] || {};
			self.applySel(comp, title, self.selDesc(comp, info, rowComp));

			var cur = ((self.state.status || {}).comps || []).find(function(x) { return x.name === comp; }) || {};
			if (cur.installed && cur.version && r.ver && cur.version !== r.ver)
				self.setMsg(_('已选择') + ' ' + title + '，点「开始安装」会替换当前已装的 ' + cur.version);
			else
				self.setMsg(_('已选择') + ' ' + title);
		}).catch(function(e) {
			self.setMsg(_('版本保存失败：') + e, true);
		});
	},

	applySel: function(comp, title, desc) {
		var ver = document.getElementById('re-ver-' + comp);
		if (ver) ver.textContent = title;
		var d = document.getElementById('re-desc-' + comp);
		if (d) d.textContent = desc || '';
		var size = document.getElementById('re-size-' + comp);
		if (size) {
			var st = ((this.state.status || {}).comps || []).find(function(x) { return x.name === comp; }) || {};
			size.textContent = this.selSizeLine(comp, this.selInfo(this.state.status, comp), st);
		}
	},

	doInstall: function() {
		var self = this;
		var disk = this.diskValue();
		var comps = this.selected();

		if (!disk) return this.setMsg(_('请先选择安装磁盘'), true);
		if (!comps.length) return this.setMsg(_('请至少选择一个运行时'), true);

		var target = disk + '/dev-env';
		var mode = this.mode();
		var st = (this.state.status && this.state.status.comps) || [];
		var sw = st.filter(function(x) {
			return comps.indexOf(x.name) >= 0 && x.installed && x.match === false;
		});
		if (sw.length && !window.confirm(_('以下组件已装其他版本，继续会删除旧版本目录后重新下载：')
			+ sw.map(function(x) { return x.title + ' ' + x.version; }).join('、') + _('。确定继续？')))
			return;
		if (mode === 'overwrite' && st.some(function(x) { return x.installed; })
			&& !window.confirm(_('覆盖重装会先删除所选已安装组件的目录（含缓存与 pip 包），然后重新下载安装。确定继续？')))
			return;
		var btn = document.getElementById('re-install');
		if (btn) btn.disabled = true;
		this.setMsg(_('正在启动安装任务…'));
		this.showLog(true);
		this.resetProgress(comps.length);

		fs.exec('/usr/libexec/runtime-installer/start.sh', [target, comps.join(','), mode]).then(function(res) {
			var r = {};
			try { r = JSON.parse((res.stdout || '').trim()); } catch (e) {}
			if (r.ok === false) {
				self.setMsg(r.msg || _('启动失败'), true);
				if (btn) btn.disabled = false;
				return;
			}
			var sb = document.getElementById('re-stop');
			if (sb) sb.disabled = false;
			self.setMsg(_('安装中，请勿关闭页面…'));
			self.startPoll();
		}).catch(function(e) {
			self.setMsg(_('启动失败：') + e, true);
			if (btn) btn.disabled = false;
		});
	},

	doStop: function() {
		var self = this;
		if (!window.confirm(_('确定停止当前安装任务？已装完的组件保留，未完成的重新点「开始安装」即可续装。'))) return;
		var b = document.getElementById('re-stop');
		if (b) b.disabled = true;
		this.setMsg(_('正在停止…'));
		fs.exec('/usr/libexec/runtime-installer/stop.sh', []).then(function(res) {
			var r = {};
			try { r = JSON.parse((res.stdout || '').trim()); } catch (e) {}
			if (r.ok === false) {
				self.setMsg(r.msg || _('停止失败'), true);
				if (b) b.disabled = false;
				return;
			}
			self.setMsg(r.msg || _('已停止安装任务'));
			self.pollOnce();
			self.refresh();
		}).catch(function(e) {
			self.setMsg(_('停止失败：') + e, true);
			if (b) b.disabled = false;
		});
	},

	// 用后端 progress.json 刷新每行与整体进度
	applyProgress: function(r) {
		var p = (r && r.progress) ? r.progress : null;
		var active = !!(r && r.running && !r.done && p);
		var doneList = (p && p.done) ? String(p.done).split(',') : [];
		var failList = (p && p.failed) ? String(p.failed).split(',') : [];
		var runList = (p && p.list) ? String(p.list).split(' ') : [];

		COMPS.forEach(function(c) {
			var bar = document.getElementById('re-pb-' + c.name);
			var fill = document.getElementById('re-pi-' + c.name);
			var desc = document.getElementById('re-pd-' + c.name);
			if (!bar || !fill || !desc) return;

			var isFail = failList.indexOf(c.name) >= 0;
			var isDone = doneList.indexOf(c.name) >= 0;
			var isCur = active && p.comp === c.name;
			var isStopped = !active && p && p.stage === 'stop' && p.comp === c.name;
			var inRun = !runList.length || runList.indexOf(c.name) >= 0;

			if (isCur) {
				var pct = parseInt(p.pct, 10) || 0;
				var indet = (p.stage === 'download' || p.stage === 'extract' || p.stage === 'toolchain')
					&& !(parseInt(p.bytes, 10) > 0);
				bar.className = 're-pbar' + (indet ? ' re-indet' : '');
				fill.style.width = pct + '%';
				var lab = STAGE_LABEL[p.stage] ? _(STAGE_LABEL[p.stage]) : _('进行中');
				var det = p.detail || '';
				desc.textContent = (det.indexOf(lab) === 0) ? det : (lab + '：' + det);
				desc.style.opacity = '.85';
			} else if (isStopped) {
				bar.className = 're-pbar';
				fill.style.width = '0%';
				desc.textContent = _('已停止（未装完）');
				desc.style.opacity = '.7';
			} else if (!inRun) {
				bar.className = 're-pbar';
				fill.style.width = '0%';
				desc.textContent = '';
			} else if (isFail) {
				bar.className = 're-pbar re-err';
				fill.style.width = '100%';
				desc.textContent = _('安装失败，再点「开始安装」会重试');
				desc.style.opacity = '.8';
			} else if (isDone) {
				bar.className = 're-pbar re-ok';
				fill.style.width = '100%';
				desc.textContent = _('已完成');
				desc.style.opacity = '.6';
			} else if (active) {
				bar.className = 're-pbar';
				fill.style.width = '0%';
				desc.textContent = _('等待中');
				desc.style.opacity = '.5';
			} else {
				bar.className = 're-pbar';
				fill.style.width = '0%';
				desc.textContent = '';
			}
		});

		var ovBar = document.getElementById('re-ov-bar');
		var ovPct = document.getElementById('re-ov-pct');
		var ovTxt = document.getElementById('re-ov-text');
		var ovWrap = document.getElementById('re-ov-wrap');
		if (!ovBar || !ovPct || !ovTxt || !ovWrap) return;

		if (active) {
			var op = parseInt(p.overall, 10) || 0;
			ovWrap.className = 're-pbar re-pbar-lg';
			ovBar.style.width = op + '%';
			ovPct.textContent = ((parseInt(p.total, 10) > 0)
				? (_('第') + ' ' + p.idx + ' / ' + p.total + ' ' + _('个') + '　') : '') + op + '%';
			var olab = STAGE_LABEL[p.stage] ? _(STAGE_LABEL[p.stage]) : '';
			var odet = p.detail || '';
			ovTxt.textContent = (!olab || odet.indexOf(olab) === 0) ? odet : (olab + '：' + odet);
		} else if (r && r.done) {
			var m = /__RTENV_DONE__ rc=(\d+)/.exec(r.text || '');
			var rc = m ? m[1] : '';
			// rc=130 是「手动停止」，用灰条表示，不算失败也不算完成
			var stopped = (rc === '130');
			// 退出码非 0 或有失败组件都算未完成
			var bad = !stopped && ((m && rc !== '0') || !!(p && p.failed));
			ovWrap.className = 're-pbar re-pbar-lg' + (stopped ? ' re-stop' : (bad ? ' re-err' : ' re-ok'));
			ovBar.style.width = stopped
				? ((parseInt(p && p.overall, 10) || 0) + '%')
				: '100%';
			ovPct.textContent = stopped
				? _('已手动停止')
				: (bad ? _('有组件未完成') : _('已完成 100%'));
			if (stopped) {
				ovTxt.textContent = _('已手动停止：已装完的组件保留，未完成的再点「开始安装」续装');
			} else if (p && p.detail) {
				ovTxt.textContent = p.detail;
			}
		}
	},

	resetProgress: function(total) {
		this.showLog(true);
		this.applyProgress({
			running: true, done: false,
			progress: {
				comp: '', stage: 'prep', pct: 0, bytes: 0,
				detail: _('正在启动安装任务…'), idx: 0, total: total || 0,
				overall: 0, done: '', failed: '', list: ''
			}
		});
	},

	startPoll: function() {
		var self = this;
		if (this.state.poll) return;
		this.state.poll = window.setInterval(function() { self.pollOnce(); }, 1500);
	},

	stopPoll: function() {
		if (this.state.poll) {
			window.clearInterval(this.state.poll);
			this.state.poll = null;
		}
	},

	pollOnce: function() {
		var self = this;
		fs.exec('/usr/libexec/runtime-installer/log.sh', []).then(function(res) {
			var out = (res.stdout || '').trim(), r;
			try { r = JSON.parse(out); } catch (e) { return; }
			self.applyProgress(r);
			var log = document.getElementById('re-log');
			if (log) {
				log.textContent = r.text || '';
				log.scrollTop = log.scrollHeight;
			}
			if (r.done) {
				self.stopPoll();
				var btn = document.getElementById('re-install');
				if (btn) btn.disabled = false;
				var sb = document.getElementById('re-stop');
				if (sb) sb.disabled = true;
				var m = /__RTENV_DONE__ rc=(\d+)/.exec(r.text || '');
				if (m && m[1] === '130')
					self.setMsg(_('安装已手动停止，未完成的组件可再点「开始安装」续装'));
				else if (m && m[1] !== '0')
					self.setMsg(_('安装结束，但存在错误，请查看日志'), true);
				else
					self.setMsg(_('安装完成，重新登录 SSH 或执行 . /etc/profile.d/runtime-installer.sh 生效'));
				self.refresh();
			} else if (!r.running) {
				self.stopPoll();
				var b2 = document.getElementById('re-install');
				if (b2) b2.disabled = false;
				var s2 = document.getElementById('re-stop');
				if (s2) s2.disabled = true;
			}
		}).catch(function() { /* 忽略瞬时错误 */ });
	},

	refresh: function() {
		var self = this;
		return Promise.all([
			this.execJSON('/usr/libexec/runtime-installer/detect.sh'),
			this.execJSON('/usr/libexec/runtime-installer/status.sh')
		]).then(function(d) {
			var st = d[1] || {};
			self.state.status = st;
			COMPS.forEach(function(c) {
				var s = (st.comps || []).find(function(x) { return x.name === c.name; }) || {};
				var row = document.querySelector('.re-row[data-comp="' + c.name + '"]');
				if (!row) return;
				var badge = row.querySelector('.re-badge');
				if (badge) {
					badge.className = 're-badge' + (s.installed ? ' re-ok' : '');
					badge.textContent = s.installed ? (_('已安装') + ' ' + (s.version || '')) : _('未安装');
				}
				var btn = row.querySelector('.re-uninst');
				if (btn) btn.disabled = !s.installed;
			});
			// Java 行按最新状态刷新描述与体积
			var jselEl = document.getElementById('re-java-sel');
			var selV = st.java && st.java.sel ? st.java.sel : self.state.javaSel;
			self.state.javaSel = selV;
			if (jselEl && selV) jselEl.value = selV;
			if (st.java) {
				var m = (st.java.lts || []).filter(function(x) { return x.v === selV; })[0] || {};
				self.applyJava({ v: selV, vnd: m.vnd, size: m.size });
			}
		}).catch(function() {});
	},

	doUninstall: function(comp) {
		var self = this;
		if (!window.confirm(_('确定卸载') + ' ' + comp + _(' 吗？该目录下的文件会被删除。'))) return;
		this.setMsg(_('正在卸载…'));
		fs.exec('/usr/libexec/runtime-installer/uninstall.sh', [comp]).then(function() {
			self.setMsg(_('已卸载') + ' ' + comp);
			self.refresh();
		}).catch(function(e) { self.setMsg(_('卸载失败：') + e, true); });
	},

	doRemoveApp: function() {
		if (!window.confirm(_('这会移除应用界面与商店条目，已安装的运行时及其命令保持可用。如需彻底清除，请先逐个卸载运行时。继续？'))) return;
		fs.exec('/usr/libexec/runtime-installer/remove-app.sh', []).then(function() {
			document.body.innerHTML = '<div style="padding:40px;font-size:16px">'
				+ _('应用已移除，请刷新页面。') + '</div>';
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
