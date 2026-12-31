// SPDX-License-Identifier: Apache-2.0
/*
 * Copyright (C) 2022-2026 sirpdboy <herboy2008@gmail.com>
 */
'use strict';
'require view';
'require fs';
'require ui';
'require uci';
'require form';
'require poll';
'require rpc';
'require network';

function checkTimeControlProcess() {
    return fs.exec('/bin/ps', ['w']).then(function(res) {
        if (res.code !== 0)
            return { running: false, pid: null };

        var lines = res.stdout.split('\n');
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (line.indexOf('timecontrolctrl') !== -1 && line.indexOf('grep') === -1) {
                var match = line.match(/^\s*(\d+)/);
                return { running: true, pid: match ? match[1] : null };
            }
        }
        return { running: false, pid: null };
    }).catch(function() {
        return { running: false, pid: null };
    });
}

function renderServiceStatus(isRunning, pid) {
    var statusText = isRunning ? _('RUNNING') : _('NOT RUNNING');
    var color = isRunning ? 'green' : 'red';
    var icon = isRunning ? '✓' : '✗';
    var html = String.format(
        '<em><span style="color:%s">%s <strong>%s %s</strong></span></em>',
        color, icon, _('TimeControl Service'), statusText);
    if (isRunning && pid)
        html += ' <small>(PID: ' + pid + ')</small>';
    return html;
}

var cbiRichListValue = form.ListValue.extend({
    renderWidget: function(section_id, option_index, cfgvalue) {
        var choices = this.transformChoices();
        var widget = new ui.Dropdown((cfgvalue != null) ? cfgvalue : this.default, choices, {
            id: this.cbid(section_id),
            sort: this.keylist,
            optional: true,
            select_placeholder: this.select_placeholder || this.placeholder,
            custom_placeholder: this.custom_placeholder || this.placeholder,
            validate: L.bind(this.validate, this, section_id),
            disabled: (this.readonly != null) ? this.readonly : this.map.readonly
        });
        return widget.render();
    },
    value: function(value, title, description) {
        if (description) {
            form.ListValue.prototype.value.call(this, value, E([], [
                E('span', { 'class': 'hide-open' }, [title]),
                E('div', { 'class': 'hide-close', 'style': 'min-width:25vw' }, [
                    E('strong', [title]),
                    E('br'),
                    E('span', { 'style': 'white-space:normal' }, description)
                ])
            ]));
        } else {
            form.ListValue.prototype.value.call(this, value, title);
        }
    }
});

return view.extend({
    load: function() {
        return Promise.all([
            uci.load('timecontrol'),
            network.getHostHints()
        ]);
    },

    render: function(data) {
        var m, s, o;
        var hosts = data[1] && data[1].hosts;

        m = new form.Map('timecontrol', _('Internet Time Control'),
            _('Users can limit their internet usage time through MAC and IP, with available IP ranges such as 192.168.110.00-192.168.10.200') + '<br/>' +
            _('时间控制方式:') + '<br/>' +
            _('1. 时间段控制: 指定的机器在设定时间段内禁止上网，其他时间能上网') + '<br/>' +
            _('2. 允许上机时长: 指定的机器上线后可以上网指定时长，超过时长后不能上网') + '<br/>' +
            _('3. 组合控制: 在时间段内+时长限制（在允许的时间段内限制上网时长）') + '<br/>' +
            _('Suggested feedback:') + ' <a href="https://github.com/sirpdboy/luci-app-timecontrol.git" target="_blank">GitHub @timecontrol</a>');

        /* ---- 状态栏 ---- */
        s = m.section(form.TypedSection);
        s.anonymous = true;
        s.render = function() {
            var statusView = E('p', { id: 'service_status' },
                '<span class="spinning"> </span> ' + _('Checking service status...'));

            function refresh() {
                return checkTimeControlProcess()
                    .then(function(res) {
                        statusView.innerHTML = renderServiceStatus(res.running, res.pid);
                    })
                    .catch(function(err) {
                        statusView.innerHTML = '<span style="color:orange">⚠ ' +
                            _('Status check failed') + '</span>';
                        console.error('Status check error:', err);
                    });
            }

            refresh();
            poll.add(refresh, 5);
            poll.start();

            return E('div', { class: 'cbi-section', id: 'status_bar' }, [
                statusView,
                E('div', { 'style': 'text-align: right; font-style: italic;' }, [
                    E('span', {}, [
                        _('© github '),
                        E('a', {
                            'href': 'https://github.com/sirpdboy',
                            'target': '_blank',
                            'style': 'text-decoration: none;'
                        }, 'by sirpdboy')
                    ])
                ])
            ]);
        };

        /* ---- 全局配置 ---- */
        s = m.section(form.TypedSection, 'timecontrol');
        s.anonymous = true;
        s.addremove = false;

        o = s.option(cbiRichListValue, 'list_type', _('Control Mode'),
            _('blacklist: Block the networking of the target address, whitelist: Only allow networking for the target address and block all other addresses.'));
        o.rmempty = false;
        o.value('blacklist', _('Blacklist'));
        o.default = 'blacklist';

        o = s.option(cbiRichListValue, 'chain', _('Control Intensity'),
            _('Pay attention to strong control: machines under control will not be able to connect to the software router backend!'));
        o.value('forward', _('Ordinary forward control'));
        o.value('input', _('Strong input control'));
        o.default = 'forward';
        o.rmempty = false;

        /* ---- 设备规则表 ---- */
	s = m.section(form.TypedSection, 'device', _('Device Rules'));
        s.addremove = true;
        s.anonymous = true;


        o = s.option(form.Value, 'comment', _('Comment'));
        o.optional = true;
        o.placeholder = _('Description');

        o = s.option(form.Flag, 'enable', _('Enabled'));
        o.rmempty = false;
        o.default = '1';

        o = s.option(form.Value, 'mac', _('IP/MAC Address'));
        o.rmempty = false;
        if (hosts) {
            var hostOptions = {};
            Object.keys(hosts).forEach(function(mac) {
                var host = hosts[mac];
                var name = host.name || ' ';
                var ips = L.toArray(host.ipaddrs || host.ipv4 || []);
                ips.forEach(function(ip) {
                    hostOptions['mac:' + mac] =
                        'MAC: %s (%s - %s)'.format(mac, ip, name);
                    hostOptions['ip:' + ip] =
                        'IP: %s (%s - %s)'.format(ip, mac, name);
                });
            });
            Object.keys(hostOptions).sort().forEach(function(key) {
                if (key.indexOf('ip:') === 0)
                    o.value(key.substring(3), hostOptions[key]);
            });
            Object.keys(hostOptions).sort().forEach(function(key) {
                if (key.indexOf('mac:') === 0)
                    o.value(key.substring(4), hostOptions[key]);
            });
        }

o = s.option(cbiRichListValue, 'time_mode', _('Time Control Mode'),
    _('period = block during specified time; duration = block after time used up; combined = allow in period, but block after max duration reached'));
o.value('period',   _('No internet connection'));
o.value('duration', _('Duration Limit (block after time used up)'));
o.value('combined', _('Allow Period + Duration Limit (allow in period, max duration)'));
o.default = 'period';
o.rmempty = false;


        /* ---- 时间段字段：period / combined 显示 ---- */
        o = s.option(form.Value, 'timestart', _('Start Time'));
        o.placeholder = '00:00';
        o.default = '00:00';
        o.depends('time_mode', 'period');
        o.depends('time_mode', 'combined');

        o = s.option(form.Value, 'timeend', _('End Time'));
        o.placeholder = '00:00';
        o.default = '00:00';
        o.depends('time_mode', 'period');
        o.depends('time_mode', 'combined');

        /* ---- 时长字段：duration / combined 显示 ---- */
        o = s.option(form.Value, 'duration', _('Allowed Duration (minutes)'));
        o.placeholder = '60';
        o.default = '60';
        o.datatype = 'min(1)';
        o.depends('time_mode', 'duration');
        o.depends('time_mode', 'combined');
        o.description = _('设备上线后允许上网的分钟数，超过后将被禁止上网');

        o = s.option(cbiRichListValue, 'reset_cycle', _('Reset Cycle'));
        o.value('daily',   _('Daily Reset'));
        o.value('weekly',  _('Weekly Reset'));
        o.value('monthly', _('Monthly Reset'));
        o.value('never',   _('Never Reset (until manual reset)'));
        o.default = 'daily';
        o.depends('time_mode', 'duration');
        o.depends('time_mode', 'combined');
        o.description = _('时长重置周期');

        /* ---- 组合模式专用 ---- */
        o = s.option(form.Flag, 'use_duration', _('Enable Duration Limit in Period'));
        o.default = '1';
        o.depends('time_mode', 'combined');
        o.description = _('在允许的时间段内限制上网时长');

        /* ---- 星期（修正：用 ListValue 而非 Value）---- */
        o = s.option(cbiRichListValue, 'week', _('Week Day (1~7)'));
        o.value('0', _('Everyday'));
        o.value('1', _('Monday'));
        o.value('2', _('Tuesday'));
        o.value('3', _('Wednesday'));
        o.value('4', _('Thursday'));
        o.value('5', _('Friday'));
        o.value('6', _('Saturday'));
        o.value('7', _('Sunday'));
        o.value('1,2,3,4,5', _('Workday'));
        o.value('6,7', _('Rest Day'));
        o.default = '0';
        o.rmempty = false;

        return m.render();
    }
});