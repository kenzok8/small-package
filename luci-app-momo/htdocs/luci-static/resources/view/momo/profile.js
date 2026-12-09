'use strict';
'require form';
'require view';
'require uci';
'require tools.momo as momo';

return view.extend({
    load: function () {
        return Promise.all([
            uci.load('momo'),
            momo.getPaths(),
        ]);
    },
    render: function (data) {
        const paths = data[1];

        let m, s, o, so;

        m = new form.Map('momo');

        s = m.section(form.NamedSection, 'config', 'config', _('Profile'));

        o = s.option(form.FileUpload, '_upload_profile', _('Upload Profile'));
        o.browser = true;
        o.enable_download = true;
        o.root_directory = paths.profiles_dir;
        o.write = function (section_id, formvalue) {
            return true;
        };

        s = m.section(form.GridSection, 'subscription', _('Subscription'));
        s.addremove = true;
        s.anonymous = false;
        s.sortable = true;
        s.modaltitle = _('Edit Subscription');
        s.handleRemove = function (section_id, ev) {
            for (const header of uci.sections('momo', 'subscription_header')) {
                if (header.subscription === section_id) {
                    uci.remove('momo', header['.name']);
                }
            }
            return this.super('handleRemove', [section_id, ev]);
        };

        o = s.option(form.Value, 'used', _('Used'));
        o.modalonly = false;
        o.optional = true;
        o.readonly = true;

        o = s.option(form.Value, 'total', _('Total'));
        o.modalonly = false;
        o.optional = true;
        o.readonly = true;

        o = s.option(form.Value, 'expire', _('Expire At'));
        o.modalonly = false;
        o.optional = true;
        o.readonly = true;

        o = s.option(form.Value, 'update', _('Update At'));
        o.modalonly = false;
        o.optional = true;
        o.readonly = true;

        o = s.option(form.Button, 'update_subscription');
        o.editable = true;
        o.inputstyle = 'positive';
        o.inputtitle = _('Update');
        o.modalonly = false;
        o.onclick = function (_, section_id) {
            return momo.updateSubscription(section_id);
        };

        o = s.option(form.Value, 'info_url', _('Subscription Info Url'));
        o.modalonly = true;

        o = s.option(form.Value, 'url', _('Subscription Url'));
        o.modalonly = true;
        o.rmempty = false;

        o = s.option(form.Value, 'user_agent', _('User Agent'));
        o.default = 'sing-box';
        o.modalonly = true;
        o.rmempty = false;
        o.value('sing-box');

        o = s.option(form.ListValue, 'prefer', _('Prefer'));
        o.default = 'remote';
        o.modalonly = true;
        o.rmempty = false;
        o.value('remote', _('Remote'));
        o.value('local', _('Local'));

        o = s.option(form.SectionValue, '_headers', form.TableSection, 'subscription_header', _('Headers'));
        o.modalonly = true;
        o.subsection.addremove = true;
        o.subsection.anonymous = true;
        o.subsection.sortable = true;
        o.subsection.filter = function (section_id) {
            const subscription = uci.get('momo', section_id, 'subscription');
            return !subscription || subscription === this.parentoption.section.section;
        };
        o.parse = function (section_id) {
            for (const header_section of this.subsection.cfgsections()) {
                uci.set('momo', header_section, 'subscription', section_id);
            }
            return this.subsection.parse(section_id);
        };

        so = o.subsection.option(form.Value, 'name', _('Header Name'));
        so.rmempty = false;

        so = o.subsection.option(form.Value, 'value', _('Header Value'));
        so.rmempty = false;

        so = o.subsection.option(form.Flag, 'for_info', _('Use for Subscription Info'));
        so.default = '1';
        so.rmempty = false;

        so = o.subsection.option(form.Flag, 'for_content', _('Use for Subscription Content'));
        so.default = '1';
        so.rmempty = false;

        return m.render();
    }
});
