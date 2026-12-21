// SPDX-License-Identifier: Apache-2.0

'use strict';
'require baseclass';

/* Colors follow the LuCI theme; dark values keep the translucent look. */
const THEME = [
	'html{--dd-card:var(--background-color-high,var(--mc-surface,var(--surface-color,#fff)));--dd-inset:rgba(100,116,139,.06);--dd-line:var(--mc-border-strong,rgba(15,23,42,.15));--dd-field-line:rgba(15,23,42,.28);--dd-dim:.84;--dd-ok:#1f7a4a;--dd-err:#b83a3a;--dd-warn:#8a5a00;--dd-accent:#2f7288}',
	'html[data-daede-dark]{--dd-card:rgba(255,255,255,.02);--dd-inset:rgba(128,128,128,.05);--dd-line:rgba(255,255,255,.08);--dd-field-line:rgba(255,255,255,.2);--dd-dim:.72;--dd-ok:#4fb87c;--dd-err:#e07f7f;--dd-warn:#e0b34a;--dd-accent:#7fd0e8}'
].join('');

const CSS = THEME + [
	'.dd-log-toolbar .dd-log-toggle[aria-pressed="true"]{background:rgba(74,160,101,.16);border-color:#4aa065;box-shadow:inset 0 0 0 1px rgba(74,160,101,.2)}',
	'.dd-log-toolbar .dd-log-toggle:focus-visible{outline:2px solid #4aa065;outline-offset:2px}',

	'.dd-wrap{padding:4px 0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}',
	'.dd-card{border:1px solid var(--dd-line);border-radius:10px;padding:9px 14px;margin-bottom:7px;box-shadow:0 2px 8px rgba(0,0,0,.03);background:var(--dd-card)}',
	/* padding/background/color reset neutralizes Argon dark's h4{#8C6900;bg:#1e1e1f;padding:.75rem 1.25rem} */
	'.dd-card-title{font-size:12px;font-weight:600;opacity:var(--dd-dim);margin:0 0 8px !important;padding:0 !important;letter-spacing:.3px;text-transform:uppercase;color:inherit !important;background:transparent !important;background-color:transparent !important;line-height:1.4 !important}',
	'.dd-status-row{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:0}',
	'.dd-status-row .dd-grow{flex:1 1 auto}',
	'.dd-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.3px;border:1px solid transparent;line-height:1.3}',
	'.dd-badge-run{color:var(--dd-ok);border-color:rgba(61,166,106,.5)}',
	'.dd-badge-stop{color:var(--dd-err);border-color:rgba(217,109,109,.55)}',
	'.dd-badge-dot{width:6px;height:6px;border-radius:50%;background:currentColor;display:inline-block}',
	'.dd-meta{font-size:13px;opacity:var(--dd-dim);font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono",monospace}',
	'.dd-meta-label{margin-right:4px}',
	'.dd-actions{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0}',
	'.dd-actions .cbi-button{font-size:13px;padding:4px 12px;border-radius:5px}',
	'.dd-actions a.cbi-button{display:inline-flex;align-items:center;gap:4px}',
	'.dd-wrap .cbi-button{font-size:13px !important;line-height:1.4 !important;min-height:0 !important;height:auto !important;padding:4px 12px !important;border-radius:5px !important;border:1px solid var(--dd-field-line) !important;background:transparent !important;color:inherit !important;box-shadow:none !important;cursor:pointer;white-space:nowrap}',
	'.dd-wrap .cbi-button:hover{background:rgba(128,128,128,.12) !important}',
	'.dd-wrap .cbi-button:disabled{opacity:.45;cursor:not-allowed}',
	'.dd-wrap .cbi-button-action,.dd-wrap .cbi-button-positive,.dd-wrap .cbi-button-add,.dd-wrap .cbi-button-edit{border-color:var(--dd-ok) !important;color:var(--dd-ok) !important}',
	'.dd-wrap .cbi-button-remove{border-color:var(--dd-err) !important;color:var(--dd-err) !important}',
	'.dd-wrap .cbi-button-remove:hover{background:rgba(217,109,109,.12) !important}',
	'.dd-wrap .cbi-button.dd-btn-ghost{border-color:var(--dd-line) !important;background:var(--dd-inset) !important}',
	'.dd-wrap .cbi-button.dd-btn-ghost:hover{background:rgba(128,128,128,.16) !important;opacity:1}',
	/* KuCAT styles every <button> with width:auto!important, min-height:2.2rem,
	   line-height:2.2rem, margin-left, uppercase and a hover translateY — that
	   inflates the 42x22 switch track into a vertical pill while the knob still
	   slides sideways. Normalize box metrics on all in-app buttons. box-shadow
	   is deliberately left to the theme: KuCAT's halo on the switch is wanted. */
	'.dd-wrap button,.dd-log-wrap button{min-height:0!important;line-height:1.4!important;margin-left:0;text-transform:none;transform:none!important}',
	'.dd-switch{position:relative;width:42px!important;height:22px!important;margin:0;padding:0;border:0!important;border-radius:999px;background:rgba(128,128,128,.28);cursor:pointer;transition:background .18s ease,opacity .18s ease;flex-shrink:0}',
	'.dd-switch .dd-switch-knob{position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:rgba(255,255,255,.96);box-shadow:0 1px 4px rgba(0,0,0,.2);transition:transform .18s ease}',
	'.dd-switch.is-on{background:rgba(74,160,101,.65)}',
	'.dd-switch.is-on .dd-switch-knob{transform:translateX(20px)}',
	'.dd-switch:disabled{opacity:.45;cursor:not-allowed}',
	'.dd-switch-label{font-size:12px;font-weight:600;opacity:var(--dd-dim);letter-spacing:.3px}',
	'.dd-switch-wrap{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}',
	'.dd-backend-card{padding:10px 14px}',
	'.dd-backend-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
	'.dd-backend-label{flex:0 0 calc(200px - 10px);font-size:14px;font-weight:600;opacity:var(--dd-dim)}',
	'.dd-backend-segment{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:7px;background:rgba(128,128,128,.12)}',
	'.dd-backend-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-width:60px;height:27px !important;min-height:27px !important;padding:0 10px !important;border:0 !important;border-radius:5px;background:transparent !important;color:inherit !important;font-size:13px !important;font-weight:500;line-height:1 !important;white-space:nowrap !important;opacity:var(--dd-dim);cursor:pointer;box-shadow:none !important;transition:background .18s ease,color .18s ease,opacity .18s ease}',
	'.dd-backend-btn:hover{background:rgba(128,128,128,.14) !important}',
	'.dd-backend-btn.is-active{background:linear-gradient(#3886a1,#2f7288) !important;color:#fff !important;opacity:1;font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.12) !important}',
	'.dd-backend-btn:disabled{opacity:.55;cursor:not-allowed}',
	'.dd-backend-state{font-size:12px;font-weight:500;opacity:var(--dd-dim);margin-left:2px}',
	'.dd-backend-btn.is-active .dd-backend-state{opacity:.85}',
	'.dd-backend-help{margin:6px 0 0 200px;font-size:13px;line-height:1.45;opacity:var(--dd-dim)}',
	'.dd-backend-help:empty{display:none}',
	'html[data-daede-theme="argon"] .dd-backend-label{flex-basis:calc(240px - 10px)}',
	'html[data-daede-theme="argon"] .dd-backend-help{margin-left:240px}',
	'@media (max-width:640px){.dd-backend-label{flex-basis:100%!important;width:100%}.dd-backend-segment{width:100%}.dd-backend-btn{flex:1;min-width:0}.dd-backend-help{margin-left:0!important}}',
	/* daed/dae settings card —— LuCI form.Map 字体/边框对齐 dd 卡片体系 */
	'.dd-settings-card{padding:10px 14px}',
	'.dd-settings-card>h2,.dd-settings-card .cbi-map>h2,.dd-settings-card .cbi-section>h3{display:none}',
	'.dd-settings-card .cbi-map>.cbi-map-descr,.dd-settings-card .cbi-section-descr{font-size:13px !important;color:inherit !important;opacity:var(--dd-dim);margin:0 0 8px !important;padding:0 !important;line-height:1.45 !important;background:transparent !important}',
	'.dd-settings-descr{font-size:13px;opacity:var(--dd-dim);margin:0 0 8px;line-height:1.45}',
	/* Strip Argon dark's #1e1e1e zebra bg and drop-shadow on inner cbi containers
	   so nested sections match the surrounding subcard cleanly. */
	'.dd-settings-card .cbi-section,.dd-settings-card .cbi-section-node,.dd-settings-card .cbi-section-remove,.dd-settings-card .cbi-section-table,.dd-settings-card .cbi-section-table-row{margin:0 !important;padding:0 !important;background:transparent !important;background-color:transparent !important;border-color:rgba(128,128,128,.16);box-shadow:none !important}',
	'.dd-settings-card .cbi-section,.dd-settings-card .cbi-section-node,.dd-settings-card .cbi-section-remove{border:0 !important}',
	'.dd-settings-card .cbi-section-node{display:flow-root;clear:both;padding-bottom:8px !important}',
	'.dd-settings-card .cbi-section-create{padding:8px 0 0 !important;margin:0 !important;background:transparent !important}',
	'.dd-settings-card .cbi-value{padding:6px 0;border:0;min-height:0;height:auto !important;clear:both}',
	/* Argon's .td.cbi-value-field padding + 40px .cbi-checkbox make table rows
	   too tall — tighten both for our compact subscription/node tables */
	'.dd-settings-card .cbi-section-table-row>td{padding:6px 10px !important}',
	'.dd-settings-card .cbi-section-table-row .cbi-checkbox{height:20px !important;min-height:0 !important}',
	'.dd-settings-card .cbi-value-title{font-size:14px !important;font-weight:500;opacity:.85;padding:6px 12px 6px 0;min-width:140px}',
	'.dd-settings-card .cbi-value-field input,.dd-settings-card .cbi-value-field select,.dd-settings-card .cbi-value-field textarea{font-size:14px !important;padding:5px 8px;border-radius:5px;border:1px solid var(--dd-field-line);background-color:var(--dd-card);color:inherit}',
	'.dd-settings-card .cbi-value-field input:focus,.dd-settings-card .cbi-value-field select:focus,.dd-settings-card .cbi-value-field textarea:focus{border-color:rgba(56,134,161,.7);outline:0;box-shadow:0 0 0 2px rgba(56,134,161,.15)}',
	'.dd-settings-card .cbi-value-description,.dd-settings-card .cbi-value-helptext{font-size:13px !important;color:inherit !important;opacity:var(--dd-dim);line-height:1.45;padding-top:3px}',
	'.dd-settings-card .cbi-dynlist .cbi-button-add,.dd-settings-card .control-group .cbi-button-neutral{padding:4px 8px !important;text-overflow:clip}',
	'.dd-settings-card .cbi-dropdown{border-color:var(--dd-field-line) !important}',
	'@media (min-width:641px){.dd-settings-card .cbi-value-field input.cbi-input-text,.dd-settings-card .cbi-value-field select,.dd-settings-card .cbi-value-field .cbi-dropdown{min-width:240px}}',
	'.dd-settings-card .cbi-section-remove{background:transparent !important;border:0 !important;box-shadow:none !important}',
	'.dd-settings-card .cbi-section-remove .cbi-button{border-color:var(--dd-err) !important;color:var(--dd-err) !important}',
	/* themes (esp. Argon) restyle checkboxes into faint, near-invisible boxes;
	   force native rendering + brand accent so the checkmark is always clear */
	'.dd-settings-card input[type="checkbox"]{-webkit-appearance:checkbox !important;appearance:checkbox !important;width:16px;height:16px;background:none !important;border:0 !important;box-shadow:none !important;background-image:none !important}',
	'.dd-settings-card input[type="checkbox"]:before,.dd-settings-card input[type="checkbox"]:after{content:none !important;display:none !important}',
	/* line the Subscriptions and Nodes grid tables up column-for-column. fixed
	   layout + explicit per-column percentages make the widths authoritative
	   across themes (Argon's auto layout otherwise sizes the empty Nodes table
	   by content, and even ignores px cell widths, so they drift apart) */
	'.dd-settings-card .cbi-section-table{table-layout:fixed !important;width:100%}',
	/* flatten the table header: Argon tints header cells (#f6f9fc), which reads
	   as an off-colour band on the white card — keep it transparent */
	'.dd-settings-card .cbi-section-table-titles,.dd-settings-card .cbi-section-table-titles .cbi-section-table-cell{background:transparent !important;background-image:none !important}',
	'.dd-settings-card .cbi-section-table-cell:nth-child(1){width:14% !important}',
	'.dd-settings-card .cbi-section-table-cell:nth-child(2){width:62% !important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
	'.dd-settings-card .cbi-section-table-cell:nth-child(3){width:10% !important}',
	'.dd-settings-card .cbi-section-table-cell:nth-child(4){width:auto !important;min-width:0 !important;white-space:nowrap;text-align:right}',
	/* icon row-action buttons stay narrow, never stretch to fill the cell */
	'.dd-settings-card .cbi-section-actions .cbi-button-edit,.dd-settings-card .cbi-section-actions .cbi-button-remove{width:auto !important;min-width:0 !important;display:inline-block !important;flex:0 0 auto !important}',
	/* proxy-test result coloring */
	'.dd-meta.dd-ok{color:var(--dd-ok);font-weight:600}',
	'.dd-meta.dd-err{color:var(--dd-err);font-weight:600}',
	/* Unified compact top bar + 2-target probe strip */
	'.dd-topbar{padding:11px 16px;margin-bottom:14px}',
	'.dd-topbar-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
	'.dd-topbar-status{display:inline-flex;align-items:center;gap:8px;order:1}',
	'.dd-topbar-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1 1 auto;order:2}',
	'.dd-topbar-tools .dd-backend-segment{margin-right:auto}',
	'.dd-topbar-switch{order:3;margin-left:auto}',
	'.dd-topbar-pid{font-size:13px;opacity:var(--dd-dim)}',
	'.dd-topbar-hint{margin-top:6px;font-size:13px;opacity:var(--dd-dim);line-height:1.45}',
	'.dd-topbar-hint:empty{display:none}',
	'.dd-probe-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:9px;padding-top:9px;border-top:1px dashed rgba(128,128,128,.18)}',
	'.dd-probe-card{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;border:1px solid var(--dd-line);background:var(--dd-inset);font-size:14px;min-width:0}',
	'.dd-probe-card.is-ok{border-color:rgba(42,168,91,.3);background:rgba(42,168,91,.05)}',
	'.dd-probe-card.is-err{border-color:rgba(201,106,90,.34);background:rgba(201,106,90,.05)}',
	'.dd-probe-icon{width:18px;height:18px;flex:0 0 18px;display:block}',
	'.dd-probe-name{flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500;opacity:.92}',
	'.dd-probe-val{flex:0 0 auto;font-size:13px;font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;opacity:.85}',
	'.dd-probe-val.dd-tone-green{color:var(--dd-ok)}',
	'.dd-probe-val.dd-tone-warn{color:var(--dd-warn)}',
	'.dd-probe-val.dd-tone-red{color:var(--dd-err)}',
	'.dd-signal{display:inline-flex;align-items:flex-end;gap:2px;flex:0 0 auto;height:14px}',
	'.dd-signal i{display:block;width:3.5px;border-radius:2px;background:rgba(128,128,128,.24)}',
	'.dd-signal i:nth-child(1){height:5px}',
	'.dd-signal i:nth-child(2){height:8px}',
	'.dd-signal i:nth-child(3){height:11px}',
	'.dd-signal i:nth-child(4){height:14px}',
	'.dd-signal-green i.active{background:#2aa85b}',
	'.dd-signal-warn i.active{background:#d39e00}',
	'.dd-signal-red i.active{background:#c96a5a}',
	'.dd-signal-offline{opacity:.75}',
	/* 5-tab flat workspace — tabs attach flush onto the top edge of the first card */
	'.dd-workspace{padding:0 !important;border:0 !important;background:transparent !important;box-shadow:none !important;margin-bottom:0}',
	'.dd-workspace>.cbi-map{margin:0 !important;padding:0 !important}',
	'.dd-ws-tabs{position:relative;z-index:1;display:flex;align-items:center;gap:4px;padding:12px 0 0;margin:0 0 -1px !important;border:0 !important;border-top:1px solid rgba(128,128,128,.16) !important;border-radius:0;background:transparent !important;overflow-x:auto;-webkit-overflow-scrolling:touch}',
	'.dd-ws-tab{display:inline-flex;align-items:center;gap:5px;height:32px !important;min-height:32px !important;padding:0 12px !important;border:0 !important;border-radius:6px 6px 0 0 !important;background:transparent !important;color:inherit !important;font-size:14px !important;font-weight:500;line-height:1 !important;opacity:var(--dd-dim);cursor:pointer;white-space:nowrap;box-shadow:none !important;transition:background .16s ease,color .16s ease,opacity .16s ease}',
	'.dd-ws-tab:hover{background:rgba(128,128,128,.14) !important;opacity:.96}',
	'.dd-ws-tab.is-active{background:linear-gradient(#3886a1,#2f7288) !important;color:#fff !important;opacity:1;font-weight:600;box-shadow:none !important}',
	'.dd-ws-badge{display:inline-flex;align-items:center;justify-content:center;min-width:19px;height:18px;padding:0 5px;border-radius:999px;font-size:12px;font-weight:600;line-height:1;background:rgba(128,128,128,.2);color:inherit;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}',
	'.dd-ws-tab.is-active .dd-ws-badge{background:rgba(255,255,255,.22);color:#fff}',
	'.dd-ws-badge.is-warn{background:rgba(217,158,0,.28);color:var(--dd-warn)}',
	'.dd-ws-tab.is-active .dd-ws-badge.is-warn{background:#e0b34a;color:#1e2228}',
	'.dd-ws-panel{display:flex;flex-direction:column;gap:12px;margin:0 !important;padding:0 !important}',
	'.dd-ws-panel>.dd-subcard:first-child,.dd-ws-panel>.dd-card:first-child{border-top-left-radius:0}',
	'.dd-ws-footer{padding-top:12px;margin-top:12px;border-top:0}',
	'.dd-subcard{padding:14px 16px;border:1px solid var(--dd-line);border-radius:10px;background:var(--dd-card)}',
	'.dd-subcard-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:0 0 10px}',
	'.dd-subcard-head .dd-card-title{margin:0 !important}',
	'.dd-subcard-actions{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}',
	/* Overview summary card (4-col PC / 2x2 mobile) */
	'.dd-ov-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}',
	'.dd-ov-item{display:flex;flex-direction:column;align-items:flex-start;gap:3px;width:100% !important;height:auto !important;min-height:0 !important;padding:10px 12px !important;margin:0 !important;border:1px solid var(--dd-line) !important;border-radius:8px !important;background:var(--dd-inset) !important;color:inherit !important;text-align:left;box-shadow:none !important;cursor:pointer;transition:border-color .16s ease,background .16s ease}',
	'.dd-ov-item:hover{border-color:rgba(56,134,161,.45) !important;background:rgba(56,134,161,.06) !important}',
	'.dd-ov-label{font-size:12px;font-weight:500;opacity:var(--dd-dim);line-height:1.3}',
	'.dd-ov-val{font-size:18px;font-weight:700;line-height:1.25;letter-spacing:-.2px;font-variant-numeric:tabular-nums}',
	'.dd-ov-sub{font-size:13px;opacity:var(--dd-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;line-height:1.3}',
	/* Privacy-protected subscription accordion */
	'.dd-sub-acc{padding:0 !important;overflow:hidden}',
	'.dd-sub-acc-bar{display:flex !important;align-items:center !important;justify-content:space-between !important;gap:10px !important;width:100% !important;height:auto !important;min-height:42px !important;padding:10px 16px !important;margin:0 !important;border:0 !important;border-radius:0 !important;background:transparent !important;color:inherit !important;cursor:pointer;box-shadow:none !important;transition:background .15s ease}',
	'.dd-sub-acc-bar:hover{background:rgba(128,128,128,.05) !important}',
	'.dd-sub-acc-left{display:inline-flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}',
	'.dd-sub-acc-chev{display:inline-block;font-size:12px;opacity:var(--dd-dim);transition:transform .16s ease}',
	'.dd-sub-acc.is-open .dd-sub-acc-chev{transform:rotate(90deg)}',
	'.dd-sub-acc-title{font-size:14px;font-weight:600;opacity:.88}',
	'.dd-sub-acc-hint{font-size:13px;opacity:var(--dd-dim);flex:0 0 auto}',
	'.dd-sub-acc-body{padding:0 16px 14px;border-top:1px solid rgba(128,128,128,.1)}',
	'.dd-sub-acc-tools{display:flex;align-items:center;gap:8px;margin-top:8px}',
	'.dd-sub-acc:not(.is-open) .dd-sub-acc-body{display:none}',
	'.dd-import-banner{border-color:rgba(217,158,0,.45)!important;background:rgba(217,158,0,.06)!important;margin-bottom:0}',
	/* Region pills — force inline-flex + auto width so mobile theme rules never stack them 100% wide */
	'.dd-region-pills{display:flex !important;flex-wrap:wrap !important;align-items:center !important;gap:6px !important;padding:2px 0;width:100% !important}',
	'.dd-region-pill{display:inline-flex !important;align-items:center !important;justify-content:center !important;width:auto !important;min-width:0 !important;max-width:none !important;flex:0 0 auto !important;height:26px !important;min-height:26px !important;padding:0 10px !important;margin:0 !important;border-radius:999px !important;border:1px solid var(--dd-field-line) !important;background:transparent !important;color:inherit !important;font-size:13px !important;line-height:1 !important;white-space:nowrap !important;cursor:pointer;box-shadow:none !important;transition:background .15s ease,border-color .15s ease,color .15s ease}',
	'.dd-region-pill:hover{border-color:rgba(56,134,161,.6)!important;background:rgba(56,134,161,.08)!important}',
	'.dd-region-pill.is-active{border-color:#3886a1!important;background:rgba(56,134,161,.2)!important;color:var(--dd-accent)!important;font-weight:600}',
	'html[data-daede-dark] .dd-region-pill.is-active{color:#82d4ee!important;border-color:#5bb4d1!important;background:rgba(91,180,209,.22)!important}',
	/* Group advanced filter collapsible + auto-generated scenario groups strip */
	'.dd-grp-adv{display:flow-root;clear:both;margin:8px 0 10px}',
	'.dd-grp-adv-btn{display:inline-flex !important;align-items:center !important;gap:6px !important;width:auto !important;height:26px !important;min-height:26px !important;padding:0 10px !important;margin:0 !important;border:1px solid var(--dd-field-line) !important;border-radius:6px !important;background:var(--dd-inset) !important;color:inherit !important;font-size:13px !important;font-weight:500;opacity:var(--dd-dim);cursor:pointer;box-shadow:none !important}',
	'.dd-grp-adv-btn:hover{opacity:1;border-color:rgba(56,134,161,.45) !important;background:rgba(56,134,161,.08) !important}',
	'.dd-grp-adv-chev{display:inline-block;font-size:12px;transition:transform .16s ease}',
	'.dd-grp-adv.is-open .dd-grp-adv-chev{transform:rotate(90deg)}',
	'.dd-grp-adv-body{display:flow-root;clear:both;margin-top:6px;padding-top:6px;border-top:1px dashed rgba(128,128,128,.16)}',
	'.dd-grp-adv:not(.is-open) .dd-grp-adv-body{display:none}',
	'.dd-auto-groups{margin-top:12px;padding-top:10px;border-top:1px dashed rgba(128,128,128,.18);display:flex;flex-direction:column;gap:8px}',
	'.dd-auto-groups-head{font-size:13px;opacity:var(--dd-dim)}',
	'.dd-auto-groups-list{display:flex;flex-wrap:wrap;gap:8px}',
	'.dd-auto-group-chip{display:inline-flex;align-items:center;gap:8px;padding:5px 10px;border-radius:7px;border:1px solid rgba(61,166,106,.32);background:rgba(61,166,106,.06);font-size:14px}',
	'.dd-auto-group-name{font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}',
	'.dd-auto-group-note{font-size:13px;opacity:var(--dd-dim)}',
	'.dd-auto-group-chip .cbi-button{padding:2px 8px !important;font-size:13px !important}',
	/* Base 3 routing flags + default outbound unified top row */
	'.dd-base-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 18px;padding:2px 0 12px;margin:0 0 10px;border-bottom:1px solid rgba(128,128,128,.12)}',
	'.dd-base-flags{display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px}',
	'.dd-base-flag{display:inline-flex !important;flex-direction:row !important;align-items:center !important;gap:7px !important;padding:0 !important;margin:0 !important;width:auto !important}',
	'.dd-base-flag .cbi-value-title{order:2;min-width:0 !important;width:auto !important;flex:0 0 auto !important;padding:0 !important;margin:0 !important;text-align:left !important;float:none !important;font-weight:500}',
	'.dd-base-flag .cbi-value-field{order:1;width:auto !important;flex:0 0 auto !important;padding:0 !important;margin:0 !important;display:inline-flex !important;align-items:center !important}',
	'.dd-base-fallback{display:inline-flex !important;flex-direction:row !important;align-items:center !important;gap:8px !important;padding:0 !important;margin:0 !important;width:auto !important}',
	'.dd-base-fallback .cbi-value-title{min-width:0 !important;width:auto !important;flex:0 0 auto !important;padding:0 !important;margin:0 !important;text-align:left !important;float:none !important;font-size:14px !important;opacity:var(--dd-dim)}',
	'.dd-base-fallback .cbi-value-field{width:150px !important;min-width:0 !important;max-width:160px !important;padding:0 !important;margin:0 !important}',
	'.dd-base-fallback .cbi-dropdown,.dd-base-fallback select,.dd-base-fallback input{width:100% !important;min-width:0 !important;max-width:100% !important;height:28px !important;min-height:28px !important;box-sizing:border-box !important}',
	/* 2x2 scenario routing cards */
	'.dd-scenario-box{margin:4px 0 10px}',
	'.dd-scenario-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}',
	/* Node concurrent speedtest panel */
	'.dd-speed-title-row{display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap}',
	'.dd-speed-filters{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 8px}',
	'.dd-speed-search{margin-left:auto;min-width:140px;max-width:200px;height:26px !important;min-height:26px !important;padding:2px 8px !important;border:1px solid var(--dd-field-line) !important;border-radius:6px !important;background:transparent !important;color:inherit !important;font-size:13px !important;box-shadow:none !important}',
	'.dd-speed-list{max-height:290px;overflow:auto;border:1px solid var(--dd-line);border-radius:8px}',
	'.dd-speed-empty{padding:20px 12px;text-align:center;font-size:14px;opacity:var(--dd-dim)}',
	'.dd-speed-row{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid rgba(128,128,128,.1);font-size:14px}',
	'.dd-speed-row:last-child{border-bottom:0}',
	'.dd-speed-reg-empty{display:inline-block;width:28px;flex:0 0 28px}',
	'.dd-speed-name{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}',
	'.dd-speed-meta{flex:0 0 auto;font-size:13px;opacity:var(--dd-dim);font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;white-space:nowrap}',
	'.dd-speed-lat{flex:0 0 auto;min-width:60px;text-align:right;font-size:13px;font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}',
	'.dd-lat-fast{color:var(--dd-ok)}',
	'.dd-lat-mid{color:var(--dd-warn)}',
	'.dd-lat-slow,.dd-lat-err{color:var(--dd-err)}',
	'.dd-lat-udp{color:var(--dd-accent)}',
	'.dd-scenario-card{position:relative;padding:10px 12px;border:1px solid var(--dd-line);border-radius:8px;background:var(--dd-inset);transition:border-color .18s ease,background .18s ease}',
	'.dd-scenario-card.is-enabled{border-color:rgba(61,166,106,.55);background:rgba(61,166,106,.06)}',
	'.dd-scenario-tag{position:absolute;top:9px;right:10px;padding:1px 6px;border-radius:4px;font-size:12px;font-weight:600;opacity:var(--dd-dim);background:rgba(128,128,128,.14);font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}',
	'.dd-scenario-card.is-enabled .dd-scenario-tag{background:rgba(61,166,106,.18);color:var(--dd-ok);opacity:1}',
	'.dd-scenario-card .dd-sc-flag{padding:0 !important;margin:0 !important;display:flex !important;flex-direction:row !important;align-items:center !important;gap:8px !important;padding-right:48px !important}',
	'.dd-scenario-card .dd-sc-flag .cbi-value-title{order:2;min-width:0 !important;width:auto !important;flex:1 1 auto !important;padding:0 !important;margin:0 !important;text-align:left !important;font-weight:600;float:none !important}',
	'.dd-scenario-card .dd-sc-flag .cbi-value-field{order:1;width:auto !important;flex:0 0 auto !important;margin:0 !important;padding:0 !important;display:inline-flex !important;align-items:center !important}',
	'.dd-scenario-card .dd-sc-desc{display:block !important;margin:5px 0 0 !important;padding:0 !important;background:none !important;font-size:13px !important;opacity:var(--dd-dim);line-height:1.45}',
	'.dd-scenario-card .dd-sc-desc::before,.dd-scenario-card .dd-sc-desc img,.dd-scenario-card .dd-sc-desc .cbi-value-helpicon{display:none !important;content:none !important}',
	'.dd-scenario-card .dd-sc-group{padding:6px 0 0 !important;margin:6px 0 0 !important;border-top:1px dashed rgba(128,128,128,.18) !important;display:flex !important;flex-direction:row !important;align-items:center !important;gap:8px !important}',
	'.dd-scenario-card .dd-sc-group.hidden,.dd-scenario-card .dd-sc-group.dd-sc-hidden{display:none !important}',
	'.dd-scenario-card .dd-sc-group .cbi-value-title{min-width:0 !important;width:auto !important;flex:0 0 auto !important;padding:0 !important;margin:0 !important;text-align:left !important;float:none !important;font-size:13px !important;opacity:var(--dd-dim)}',
	'.dd-scenario-card .dd-sc-group .cbi-value-field{flex:1 1 auto !important;width:auto !important;margin:0 !important;padding:0 !important}',
	'.dd-scenario-card .dd-sc-group .cbi-dropdown,.dd-scenario-card .dd-sc-group select,.dd-scenario-card .dd-sc-group input{max-width:100% !important;width:100% !important;height:28px !important;min-height:28px !important}',
	/* Blend closed LuCI .cbi-dropdown trigger into routing cards across Bootstrap Dark & Argon */
	'.dd-base-fallback .cbi-dropdown,.dd-scenario-card .dd-sc-group .cbi-dropdown{background:var(--dd-inset) !important;background-image:none !important;box-shadow:none !important;border:1px solid var(--dd-field-line) !important;border-radius:6px !important}',
	'.dd-scenario-card.is-enabled .dd-sc-group .cbi-dropdown{background:rgba(61,166,106,.06) !important;border-color:rgba(61,166,106,.32) !important}',
	'.dd-base-fallback .cbi-dropdown:not([open])>ul,.dd-base-fallback .cbi-dropdown:not([open])>ul>li,.dd-scenario-card .dd-sc-group .cbi-dropdown:not([open])>ul,.dd-scenario-card .dd-sc-group .cbi-dropdown:not([open])>ul>li{background:transparent !important;background-image:none !important;box-shadow:none !important}',
	'@media (max-width:640px){.dd-ov-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.dd-ov-item{padding:9px 10px !important}.dd-ov-val{font-size:17px}.dd-sub-acc-bar{padding:10px 12px !important}.dd-sub-acc-body{padding:0 12px 12px}.dd-topbar{padding:10px 12px}.dd-topbar-status{order:1}.dd-topbar-switch{order:2;margin-left:auto}.dd-topbar-tools{order:3;width:100%;justify-content:space-between}.dd-topbar-tools .dd-backend-segment{width:auto !important;margin-right:0}.dd-topbar-tools .dd-backend-btn{flex:0 0 auto !important;min-width:54px !important;white-space:nowrap !important}.dd-base-bar{flex-direction:column;align-items:stretch}.dd-base-fallback{width:100% !important;justify-content:space-between}.dd-base-fallback .cbi-value-field{flex:1 1 auto !important;max-width:none !important}.dd-scenario-grid{grid-template-columns:1fr}.dd-speed-search{margin-left:0;width:100%;max-width:none}.dd-speed-meta{display:none}.dd-probe-grid{gap:6px}.dd-probe-card{padding:5px 7px;gap:5px;font-size:13px}.dd-probe-icon{width:15px;height:15px;flex:0 0 15px}.dd-probe-val{font-size:12px}.dd-signal i{width:3px}.dd-ws-tabs{gap:4px;justify-content:space-between}.dd-ws-tab{flex:1 1 0;justify-content:center;height:28px !important;min-height:28px !important;padding:0 6px !important;font-size:14px !important}.dd-ws-panel>.dd-subcard:first-child,.dd-ws-panel>.dd-card:first-child{border-top-right-radius:0}.dd-settings-card .dd-region-pills{display:flex !important;flex-wrap:wrap !important;gap:5px !important}.dd-settings-card .dd-region-pill{width:auto !important;flex:0 0 auto !important;height:25px !important;min-height:25px !important;padding:0 8px !important;font-size:13px !important}}',
	'@media (max-width:340px){.dd-probe-grid{grid-template-columns:1fr}}',
	/* 手风琴折叠组 —— 视觉与 clashoo cl-component-adv 一致 */
	'.dd-adv{margin-top:10px}',
	'.dd-adv-bar{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;cursor:pointer;user-select:none;font-size:14px;font-weight:600;background:var(--dd-inset);border:1px solid var(--dd-line);border-radius:7px;color:inherit;opacity:var(--dd-dim)}',
	'.dd-adv-bar:hover{background:rgba(56,134,161,.08);opacity:1}',
	'.dd-adv-chevron{font-size:15px;font-weight:700;transition:transform .2s}',
	'.dd-adv:not(.dd-closed) .dd-adv-chevron{transform:rotate(90deg)}',
	'.dd-adv-body{margin-top:8px;padding:2px 4px 4px}',
	'.dd-adv.dd-closed .dd-adv-body{display:none}',
	/* display:block kills the ~5px inline-block baseline gap that made the
	   overlay pre (inset:0) ~5px taller than the textarea — the two layers'
	   scrollbars and glyphs would otherwise drift apart on mobile */
	'.dd-editor{display:block;width:100%;min-height:460px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono",monospace;font-size:13px;line-height:1.5;box-sizing:border-box;resize:vertical;border-radius:6px 6px 0 0}',
	/* syntax-highlight overlay: a <pre> sits behind a transparent <textarea>.
	   both share identical box metrics so glyphs line up; the textarea stays the
	   real editor (caret, selection, insert-at-cursor, jump-to-line all native) */
	'.dd-edit-wrap{position:relative}',
	'.dd-edit-wrap .dd-editor,.dd-edit-wrap .dd-hl{margin:0;padding:10px 12px;border-width:1px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono",monospace;font-size:13px;line-height:1.5;letter-spacing:0;tab-size:4;white-space:pre;word-break:normal;overflow:auto;box-sizing:border-box}',
	/* resize:vertical renders the same corner grip as the textarea (pointer-events
	   keeps it inert), so both layers' scrollbar tracks stay the same length on
	   mobile — the textarea's resize grip otherwise shortens its track and the
	   thumbs drift, ghosting the highlight underneath */
	'.dd-edit-wrap .dd-hl{position:absolute;inset:0;margin:0;resize:vertical;border:1px solid transparent;border-radius:6px 6px 0 0;pointer-events:none;background:#f6f8fa;color:#3b4252;z-index:1}',
	/* reset Argon's code{background:var(--lighter)} so the overlay inherits the
	   pre background uniformly — otherwise a dark pre shows as side bars.
	   color:inherit so plain text follows .dd-hl (light in dark mode) instead of
	   the theme's own code{color}, which is dark and vanishes on a dark pre */
	'.dd-edit-wrap .dd-hl code{font:inherit;white-space:inherit;word-break:inherit;display:block;color:inherit !important;background:transparent !important;padding: 0px}',
	'.dd-edit-wrap .dd-editor-hl{position:relative;z-index:2;color:transparent !important;background:transparent !important;caret-color:#2f7288;border:1px solid var(--dd-field-line)}',
	'.dd-edit-wrap .dd-editor-hl::placeholder{color:rgba(128,128,128,.55)}',
	/* keep selected text transparent too — else the browser force-colors it and
	   it ghosts over the highlight pre underneath */
	'.dd-edit-wrap .dd-editor-hl::selection{background:rgba(56,134,161,.25);color:transparent}',
	'@media screen and (max-device-width:600px){.dd-edit-wrap .dd-editor,.dd-edit-wrap .dd-hl,.dd-edit-wrap .dd-hl code{font-size:16px}}',
	'.dh-c{color:#8a919a}',
	'.dh-s{color:#2a8a4a}',
	'.dh-k{color:#9a3fb5}',
	'.dh-f{color:#2f7288}',
	'.dh-o{color:#c2772a}',
	'.dh-g{color:#b0226a}',
	'html[data-daede-dark] .dd-edit-wrap .dd-hl{color:#c8cdd6;background:#1e2228}',
	'html[data-daede-dark] .dd-edit-wrap .dd-editor-hl{caret-color:#7fd0e8}',
	'html[data-daede-dark] .dh-c{color:#6b7280}',
	'html[data-daede-dark] .dh-s{color:#7ec699}',
	'html[data-daede-dark] .dh-k{color:#c792ea}',
	'html[data-daede-dark] .dh-f{color:#82c4dd}',
	'html[data-daede-dark] .dh-o{color:#e0a35a}',
	'html[data-daede-dark] .dh-g{color:#ec6fa8}',
	'.dd-editor-footer{display:flex;flex-wrap:wrap;align-items:center;gap:14px;padding:5px 10px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;background:var(--dd-inset);border:1px solid var(--dd-line);border-top:0;border-radius:0 0 6px 6px;color:inherit}',
	'.dd-editor-footer .dd-fb-item{display:inline-flex;align-items:center;gap:5px}',
	'.dd-editor-footer .dd-fb-key{opacity:var(--dd-dim)}',
	'.dd-editor-footer .dd-fb-warn{color:var(--dd-warn);font-weight:600}',
	'.dd-editor-footer .dd-fb-ok{color:var(--dd-ok);font-weight:600}',
	/* same height as the action buttons */
	'.dd-insert-select{font-size:13px;line-height:1.4;height:29px;padding:0 10px;border-radius:5px;border:1px solid var(--dd-field-line);background-color:var(--dd-card);color:inherit;cursor:pointer;box-sizing:border-box}',
	'.dd-insert-select:hover{border-color:rgba(56,134,161,.55)}',
	'.dd-editor-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}',
	'.dd-editor-status{margin-left:auto;font-size:13px;opacity:0;transition:opacity .25s ease;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}',
	'.dd-editor-status.show{opacity:1}',
	'.dd-editor-status.ok{color:var(--dd-ok)}',
	'.dd-editor-status.err{color:var(--dd-err)}',
	'.dd-editor-hint{font-size:13px;opacity:var(--dd-dim);line-height:1.5;margin:0 0 8px;padding:7px 10px;border-radius:6px;background:rgba(56,134,161,.06)}',
	'.dd-editor-hint b{font-weight:600;opacity:.85}',
		'.dd-sub-card{margin:0 0 10px;padding:10px 14px;border:0;border-radius:8px;background:transparent}',
		'.dd-sub-card-title{font-size:12px;font-weight:600;opacity:var(--dd-dim);margin:0 0 8px;letter-spacing:.3px;text-transform:uppercase}',
		'.dd-sub-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
		'.dd-sub-row input{flex:1;min-width:200px;font-size:14px;padding:6px 10px;border-radius:5px;border:1px solid var(--dd-field-line);background:transparent;color:var(--text-color,inherit)}',
		'.dd-sub-row input:focus{border-color:rgba(74,160,101,.55);outline:0;box-shadow:0 0 0 2px rgba(74,160,101,.12)}.dd-sub-row input::placeholder{opacity:.45;color:rgba(92,102,120,.8)}',
		'.dd-sub-apply{font-size:13px;padding:5px 14px;border-radius:5px;border:1px solid #4aa065;color:var(--dd-ok);background:transparent;cursor:pointer;white-space:nowrap;font-weight:600}',
		'.dd-sub-apply:hover{background:rgba(74,160,101,.12)}',
		'.dd-sub-apply:disabled{opacity:.45;cursor:not-allowed}',
		'.dd-sub-status{font-size:13px;margin-left:8px;opacity:0;transition:opacity .2s;white-space:nowrap}',
		'.dd-sub-status.show{opacity:1}',
	'.dd-ph-warn{display:none;font-size:14px;line-height:1.6;margin:0 0 8px;padding:10px 12px;border-radius:6px;background:rgba(217,158,0,.08);color:inherit}',
	'.dd-ph-warn.show{display:block}',
	'.dd-manual-note{margin:12px 2px 0;font-size:14px;line-height:1.5;overflow-wrap:anywhere}',
	'.dd-ph-warn-title{font-weight:600;margin-bottom:6px;color:var(--dd-warn);font-size:14px}',
	'.dd-ph-howto{margin:4px 0 8px;opacity:.85}',
	'.dd-ph-howto code{padding:1px 5px;border-radius:3px;background:rgba(128,128,128,.18);font-size:13px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}',
	'.dd-ph-list{margin:6px 0 0;padding:6px 0 0;list-style:none;border-top:1px dashed rgba(217,158,0,.3)}',
	'.dd-ph-list-label{font-size:12px;opacity:var(--dd-dim);margin:0 0 4px}',
	'.dd-ph-list li{padding:2px 0;display:flex;gap:8px;align-items:baseline;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px}',
	'.dd-ph-list .dd-ph-ln{display:inline-block;min-width:38px;text-align:center;padding:1px 4px;border-radius:3px;background:rgba(217,158,0,.18);color:var(--dd-warn);opacity:.95;cursor:pointer;font-weight:600;text-decoration:none}',
	'.dd-ph-list .dd-ph-ln:hover{background:rgba(217,158,0,.32)}',
	'html[data-daede-dark] .dd-ph-list .dd-ph-ln{color:#f0c763;background:rgba(217,158,0,.22)}',
	'.dd-ph-list .dd-ph-txt{opacity:var(--dd-dim);word-break:break-all}',
	'html[data-daede-dark] .dd-card{box-shadow:none}',
	/* No prefers-color-scheme dark block: OS dark mode must NOT force a dark
	   editor when the user picked a LIGHT theme. Dark styling is driven solely
	   by data-daede-dark (detectTheme reads the real page background). */
	/* status card line-2 meta (backend · pid), below the badge+toggle line */
	'.dd-status-meta{display:flex;flex-wrap:wrap;gap:10px;margin-top:6px}',
	/* lightweight borderless icon row actions — cleaner tables with less box noise */
	'.dd-settings-card .cbi-section-actions .cbi-button-edit,.dd-settings-card .cbi-section-actions .cbi-button-remove{font-size:0 !important;padding:4px 7px !important;min-width:0 !important;border:0 !important;background:transparent !important;opacity:.72}',
	'.dd-settings-card .cbi-section-actions .cbi-button-edit:hover{opacity:1;background:rgba(74,160,101,.14) !important}',
	'.dd-settings-card .cbi-section-actions .cbi-button-remove:hover{opacity:1;background:rgba(217,109,109,.14) !important}',
	'.dd-settings-card .cbi-section-actions .cbi-button-edit::before{content:"\\270E";font-size:15px;line-height:1}',
	'.dd-settings-card .cbi-section-actions .cbi-button-remove::before{content:"\\1F5D1\\FE0E";font-size:15px;line-height:1}',
	/* phone: keep each subscription/node row on ONE line; the URL cell
	   middle-ellipsizes (via ellipsisCell) and flex-shrinks to fit the screen */
	'@media (max-width:600px){',
	'.dd-settings-card .cbi-section-table-titles{display:none !important}',
	/* drop table layout so flex rows are constrained to the card width and the
	   URL cell can actually shrink (a flex <tr> inside table-layout:fixed grows
	   past the table and overflows the screen on narrow/Argon) */
	'.dd-settings-card .cbi-section-table{display:block !important;table-layout:auto !important;width:auto !important;overflow:visible !important}',
	'.dd-settings-card .cbi-section-table>tbody,.dd-settings-card .cbi-section-table>div{display:block !important;width:auto !important}',
	'.dd-settings-card .cbi-section-table-row{display:flex !important;flex-wrap:nowrap !important;width:auto !important;align-items:center;gap:6px;padding:5px 0;margin:0;border:0;border-bottom:1px solid rgba(128,128,128,.15);background:transparent}',
	/* target the real cells (td.cbi-value-field / actions) — LuCI forces them
	   block+full-width at mobile, so override on the direct children */
	'.dd-settings-card .cbi-section-table-row>td{display:inline-block !important;align-self:center !important;width:auto !important;padding:0 !important;border:0 !important;background:transparent !important;box-shadow:none !important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0 !important}',
	'.dd-settings-card .cbi-section-table-row>td::before{content:none !important;display:none !important}',
	'.dd-settings-card .cbi-section-table-row>td input{vertical-align:middle !important;margin:0 !important}',
	'.dd-settings-card .cbi-section-table-row>td:nth-child(1){flex:0 0 auto !important;max-width:60px;font-size:13px}',
	'.dd-settings-card .cbi-section-table-row>td:nth-child(2){flex:1 1 auto !important}',
	'.dd-settings-card .cbi-section-table-row>td:nth-child(3){flex:0 0 auto !important;text-align:center}',
	'.dd-settings-card .cbi-section-table-row>td.cbi-section-actions{flex:0 0 auto !important;display:flex;gap:4px}',
	/* clear the floated title so a Flag description gets the full row width
	   instead of wrapping around it (e.g. "局域网 / 私有地址不走代理。") */
	'.dd-settings-card .cbi-section-table-row.placeholder>td{max-width:none !important;flex:1 1 100% !important;white-space:normal !important;overflow:visible !important}',
	'.dd-settings-card .cbi-value-description,.dd-settings-card .cbi-value-helptext{clear:both;width:auto}',
	'}',
	'.dd-converter{width:100%!important}',
	'.dd-conv-card{padding:18px 20px;margin-bottom:12px}',
	'.dd-conv-url-row{display:grid;grid-template-columns:minmax(280px,1fr) 280px max-content;align-items:center;gap:8px}',
	'.dd-conv-import,.dd-conv-toolbar,.dd-conv-heading{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
	'.dd-converter input:not([type="checkbox"]),.dd-converter select,.dd-converter .cbi-button{box-sizing:border-box!important;height:32px!important;min-height:32px!important;margin:0!important;font-size:14px!important;line-height:22px!important}',
	'.dd-converter input:not([type="checkbox"]),.dd-converter select{padding:4px 8px!important;border:1px solid var(--dd-field-line)!important;border-radius:6px!important;background-color:var(--dd-card);color:inherit;box-shadow:none!important}',
		'.dd-converter input::placeholder,.dd-conv-yaml::placeholder,.dd-conv-filter::placeholder,.dd-conv-airport-name::placeholder{color:inherit;opacity:.55}',
	'.dd-converter select{padding-right:28px!important}',
	'.dd-converter .cbi-button{padding:4px 12px!important}',
	'.dd-conv-url-row input,.dd-conv-filter,.dd-conv-target,.dd-conv-ua,.dd-conv-yaml{box-sizing:border-box;border:1px solid var(--dd-field-line);border-radius:6px;background-color:var(--dd-card);color:inherit;font-size:14px;padding:7px 9px}',
	'.dd-conv-url-row input{width:100%;min-width:0}',
	'.dd-conv-ua{width:280px;max-width:280px}',
	'.dd-conv-yaml{width:100%;min-height:150px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;line-height:1.5}',
	'.dd-conv-or{text-align:center;font-size:13px;opacity:var(--dd-dim);margin:7px 0}',
	'.dd-conv-heading{justify-content:space-between;gap:10px;margin-bottom:10px}',
	'.dd-conv-heading .dd-card-title{margin:0}',
	'.dd-conv-summary{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:4px 10px;font-size:13px;font-variant-numeric:tabular-nums}',
	'.dd-conv-summary-item{display:inline-flex;align-items:baseline;gap:4px;white-space:nowrap;color:inherit;opacity:var(--dd-dim)}',
	'.dd-conv-summary-item strong{font-size:14px;font-weight:650;opacity:1;color:inherit}',
	'.dd-conv-summary-label{font-size:12px}',
	'.dd-conv-toolbar{margin-bottom:8px}',
	'.dd-conv-region{min-width:120px}',
	'.dd-conv-exclude{min-width:170px}',
	'.dd-conv-filter{margin-left:auto;min-width:200px}',
	'.dd-conv-quota{margin:0 0 10px;padding:8px 11px;border-radius:7px;background:rgba(56,134,161,.07);border:1px solid rgba(56,134,161,.18)}',
	'.dd-conv-quota-text{font-size:13px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;margin-bottom:5px;opacity:.85}',
	'.dd-conv-quota-track{height:6px;border-radius:999px;background:rgba(128,128,128,.2);overflow:hidden}',
	'.dd-conv-quota-fill{height:100%;border-radius:999px;background:#3da66a;transition:width .25s ease}',
	'.dd-conv-quota-fill.is-warn{background:#d96d6d}',
	'.dd-conv-region-tag{display:inline-block;margin-right:6px;padding:0 5px;border-radius:4px;font-size:12px;font-weight:600;background:rgba(56,134,161,.14);color:var(--dd-accent);vertical-align:middle}',
	'.dd-conv-results{border:1px solid var(--dd-line);border-radius:7px;max-height:420px;overflow:auto}',
	'.dd-conv-empty{display:flex;align-items:center;justify-content:center;min-height:72px;padding:16px;text-align:center;font-size:13px;opacity:var(--dd-dim)}',
	'.dd-conv-result{display:grid;grid-template-columns:22px minmax(100px,1fr) 90px minmax(130px,1.3fr);gap:8px;align-items:center;padding:7px 9px;border-bottom:1px solid rgba(128,128,128,.13);font-size:14px}',
	'.dd-conv-result:last-child{border-bottom:0}',
	'.dd-conv-result input[type="checkbox"]{-webkit-appearance:checkbox !important;appearance:checkbox !important;accent-color:#4aa065;width:16px !important;height:16px !important;min-height:0 !important;padding:0 !important;margin:0 !important;border:0 !important;background:none !important;background-image:none !important;box-shadow:none !important;vertical-align:middle;cursor:pointer}',
	'.dd-conv-result input[type="checkbox"]::before,.dd-conv-result input[type="checkbox"]::after{content:none !important;display:none !important}',
	'.dd-conv-name,.dd-conv-result-state{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
	'.dd-conv-proto{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px;opacity:var(--dd-dim)}',
	'.dd-conv-result-state.good,.dd-conv-status.ok{color:var(--dd-ok)}',
	'.dd-conv-result-state.dup{opacity:var(--dd-dim)}',
	'.dd-conv-result-state.bad,.dd-conv-status.err{color:var(--dd-err)}',
	'.dd-conv-import label{font-size:14px;font-weight:600;opacity:var(--dd-dim)}',
	'.dd-conv-airport{display:grid;grid-template-columns:max-content minmax(240px,420px) max-content 130px;gap:8px;align-items:center;margin-bottom:9px;padding-bottom:9px;border-bottom:1px solid rgba(128,128,128,.15)}',
	'.dd-conv-airport .dd-conv-target,.dd-conv-airport-name{box-sizing:border-box;width:100% !important;min-width:0 !important;height:32px !important;min-height:32px !important;margin:0 !important;padding:4px 8px !important;border:1px solid var(--dd-field-line);border-radius:6px;background-color:var(--dd-card);color:inherit;font-size:14px !important;line-height:22px !important;box-shadow:none}',
	'.dd-conv-airport-name{max-width:420px}',
	'.dd-conv-group-summary{margin:2px 0 10px;padding:9px 11px;border-left:3px solid rgba(74,160,101,.65);border-radius:3px;background:rgba(74,160,101,.07);font-size:14px;line-height:1.5}',
	'.dd-conv-group-summary.err{border-left-color:#d96d6d;background:rgba(217,109,109,.07);color:var(--dd-err)}',
	'.dd-conv-submit{justify-content:flex-end}',
	'.dd-conv-import .cbi-button{margin-left:auto}',
	'.dd-conv-status{margin-top:9px;font-size:13px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;min-height:16px}',
	'.dd-daed-login{box-sizing:border-box;width:min(560px,100%);margin:0 auto}',
	'.dd-daed-login .cbi-value{display:grid!important;grid-template-columns:110px minmax(0,1fr)!important;gap:12px;align-items:center;padding:6px 0!important}',
	'.dd-daed-login .cbi-value-title,.dd-daed-login .cbi-value-field{box-sizing:border-box;width:auto!important;min-width:0!important;margin:0!important;padding:0!important}',
	'.dd-daed-login .cbi-value-field input{box-sizing:border-box;width:100%!important;max-width:none!important;min-width:0!important;height:36px!important;margin:0!important;padding:6px 10px!important}',
	'.dd-daed-login-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}',
	'@media(max-width:640px){.dd-conv-card{padding:14px}.dd-conv-heading{align-items:flex-start}.dd-conv-heading .dd-card-title{width:100%}.dd-conv-summary{justify-content:flex-start;width:100%;gap:5px 12px;padding-top:2px}.dd-conv-summary-item{min-width:74px}.dd-conv-region,.dd-conv-exclude,.dd-conv-filter{margin-left:0;width:100%;max-width:none}.dd-conv-result{grid-template-columns:20px minmax(90px,1fr) 68px}.dd-conv-result-state{grid-column:2/4;font-size:13px}.dd-conv-submit .cbi-button{width:100%!important}.dd-conv-airport{grid-template-columns:82px minmax(0,1fr)}.dd-conv-airport>*{max-width:none !important}.dd-conv-url-row{grid-template-columns:1fr}.dd-conv-url-row input,.dd-conv-url-row .dd-conv-ua,.dd-conv-url-row .cbi-button{width:100%;max-width:none}.dd-daed-login .cbi-value{grid-template-columns:1fr!important;gap:4px}.dd-daed-login-actions .cbi-button{flex:1 1 0}}'
].join('');

/* Themes flag dark mode differently (Argon has no common flag), so read the
   first opaque page background instead. */
function detectTheme() {
	const root = document.documentElement;
	const sheets = Array.prototype.map.call(document.styleSheets, function(sheet) { return sheet.href || ''; }).join(' ');
	root.setAttribute('data-daede-theme', /\/argon\//.test(sheets) ? 'argon' : 'bootstrap');

	const probe = [ document.body, root ];
	let dark = false;
	for (let i = 0; i < probe.length; i++) {
		const m = getComputedStyle(probe[i]).backgroundColor.match(/[\d.]+/g);
		if (!m || (m.length >= 4 && parseFloat(m[3]) < 0.1)) continue;
		dark = 0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2] < 128;
		break;
	}
	root.toggleAttribute('data-daede-dark', dark);
}

let watching = false;

function syncTheme() {
	detectTheme();
	if (watching) return;
	watching = true;
	/* second read: the background may still be fading after a theme switch */
	const update = function() { detectTheme(); setTimeout(detectTheme, 400); };
	new MutationObserver(update).observe(document.documentElement, {
		attributes: true,
		attributeFilter: [ 'class', 'data-darkmode', 'data-theme', 'data-bs-theme', 'data-mode', 'data-argon-mode' ]
	});
	new MutationObserver(update).observe(document.body, { attributes: true, attributeFilter: [ 'class' ] });
	window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', update);
}

return baseclass.extend({ CSS: CSS, THEME: THEME, syncTheme: syncTheme });
