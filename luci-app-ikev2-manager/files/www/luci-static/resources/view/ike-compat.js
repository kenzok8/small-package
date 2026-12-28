'use strict';
'require baseclass';
'require rpc';
'require ui';
'require poll';

function size(v) {
    const units=['B','KiB','MiB','GiB','TiB'];
    let n=Number(v),i=0;
    while(n>=1024&&i<units.length-1){n/=1024;i++;}
    return n.toFixed(i?2:0)+' '+units[i];
}
function age(s) {
    return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(v=>String(v).padStart(2,'0')).join(':');
}
const api = {};
for (const [method,params] of Object.entries({
    status:[], disconnect:['token'], releasePort:[], configure:['l2tp','xauth','psk','address','dns','lpool','xpool','out'],
    user:['name','password','l2tp','xauth'],remove:['name']
})) api[method]=rpc.declare({object:'ike.compat',method,params,reject:true});

const txt=v=>document.createTextNode(String(v??''));
const btn=(name,click,cls='')=>E('button',{type:'button',class:'btn cbi-button '+cls,click},[txt(name)]);
const flex=(...children)=>E('div',{style:'display:flex;gap:1rem;align-items:center;flex-wrap:wrap;margin:.8rem 0'},children);
function field(label,value='',type='text',hint='') {
    const input=E('input',{class:'cbi-input-text',type,autocomplete:type==='password'?'new-password':'off',placeholder:hint});
    input.value=value;
    return {input,node:E('label',{style:'display:grid;gap:.35rem'},[txt(label),input])};
}
function toggle(title,on) {
    const input=E('input',{type:'checkbox'});
    input.checked=!!on;
    return {input,node:E('label',{},[input,txt(' '+title)])};
}
function secret(label,hint) {
    const f=field(label,'','password',hint);
    f.node.append(flex(btn('生成',()=>{
        const bytes=crypto.getRandomValues(new Uint8Array(20));
        f.input.value=Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
        f.input.type='text';
    }),btn('显示 / 隐藏',()=>{f.input.type=f.input.type==='text'?'password':'text';})));
    return f;
}
return baseclass.extend({
    handleSave:null,handleSaveApply:null,handleReset:null,
    load(){return api.status();},
    render(state){
        const write=location.protocol==='https:'&&L.hasViewPermission();
        const root=E('div'),live=E('div');
        let busy=false;
        const warn=e=>ui.addNotification(null,E('p',{},[txt(e.message||e)]),'error');
        const close=()=>ui.hideModal();
        const details=E('details',{},[E('summary',{},[txt('近期认证与配置日志')]),
            E('pre',{style:'white-space:pre-wrap;overflow-wrap:anywhere;max-height:20rem;overflow:auto'})]);
        let polling=false,revision=0;
        function disconnect(row) {
            const protocol=row.kind==='l2tp'?'L2TP/IPsec':'Cisco XAuth';
            ui.showModal('断开会话',[
                E('p',{},[txt('断开 '+row.name+' 的 '+protocol+' 连接（'+row.peer+' → '+row.ip+'）？设备仍可重新连接。')]),
                flex(btn('取消',close),btn('确认断开',async()=>{
                    if(busy)return;
                    busy=true;revision++;
                    try{
                        const result=await api.disconnect(row.token);
                        if(!result.ok)throw Error(result.error||'断开未确认');
                        ui.addNotification(null,E('p',{},[txt('所选会话已断开')]),'info');
                    }catch(e){warn(e);}
                    finally{close();busy=false;await refresh();}
                },'cbi-button-negative'))]);
        }
        function update(s) {
            const log=details.querySelector('pre');
            const message=s.logError?'读取系统日志失败，请检查 logread':s.log||'暂无记录';
            if(log.textContent!==message)log.textContent=message;
            const ok=Array.isArray(s.rows),rows=ok?s.rows:[];
            const count=k=>ok?rows.filter(r=>!r.pending&&(!k||r.kind===k)).length:'—';
            const service=k=>s.error?'未知':!s[k]?'关闭':s[k+'Up']?'已加载':'未就绪';
            const cards=[['L2TP/IPsec',service('l2tp')],['Cisco XAuth',service('xauth')],
                ['在线会话',count()],['L2TP 在线',count('l2tp')],['XAuth 在线',count('xauth')]];
            const headers=['协议','用户','状态','隧道地址','连接地址','在线时间','上传 / 下载','操作'];
            const table=E('div',{style:'overflow:auto'},[E('table',{class:'table'},[
                E('thead',{},[E('tr',{class:'tr'},headers.map(h=>E('th',{class:'th'},[txt(h)])))]),
                E('tbody',{},rows.map(r=>E('tr',{class:'tr'},[
                    r.kind==='l2tp'?'L2TP/IPsec':'Cisco XAuth',r.name,r.pending?'待确认':'在线',
                    r.ip,r.peer,age(r.age),size(r.rx)+' / '+size(r.tx),write?btn('断开',()=>disconnect(r)):'只读'
                ].map(v=>E('td',{class:'td'},[typeof v==='string'?txt(v):v])))))])]);
            live.replaceChildren(flex(btn('刷新',refresh),E('small',{},[txt('状态更新于 '+new Date().toLocaleTimeString()+' · 每 5 秒刷新 · 本机监听 '+(s.address||'—'))])),
                E('div',{style:'display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px;margin:1rem 0'},
                    cards.map(([k,v])=>E('div',{style:'border:1px solid #8799aa55;border-radius:8px;padding:14px'},[
                        E('small',{},[txt(k)]),E('div',{style:'font-size:1.35rem;font-weight:600;margin-top:5px'},[txt(v)])]))),
                E('h3',{},[txt('在线设备')]),!ok?E('p',{},[txt('会话状态不可用，请刷新。')]):rows.length?table:E('p',{},[txt('当前没有已登录的兼容协议用户。')]));
        }
        async function refresh(){
            if(busy||document.hidden||!root.isConnected||root.closest('[hidden]'))return;
            const seq=++revision;
            try{const s=await api.status();if(seq===revision)update(s);}
            catch(e){if(seq===revision)update({error:true,logError:true});}
        }
        async function apply(fn){
            if(busy)return;
            busy=true;revision++;
            try{
                const r=await fn();
                if(!r.ok)throw Error(r.error||'操作未确认');
                close();
                state=await api.status();
                draw();
                root.dispatchEvent(new CustomEvent('ike-changed',{bubbles:true}));
                ui.addNotification(null,E('p',{},[txt('配置已应用')]),'info');
            }catch(e){warn(e);}finally{busy=false;}
        }
        function edit(u){
            const name=field('用户名',u?.name||'');
            name.input.readOnly=!!u;
            const pw=secret('密码',u?'留空保留原密码':'至少 12 位');
            const l=toggle('允许 L2TP',u?.l2tp),x=toggle('允许 XAuth',u?.xauth);
            ui.showModal(u?'编辑用户':'新增用户',[
                name.node,pw.node,flex(l.node,x.node),
                E('p',{},[txt('关闭两项权限可停用用户。更改密码或收回权限会断开受影响协议的连接。')]),
                flex(btn('取消',close),btn('保存用户',()=>apply(()=>api.user(name.input.value.trim(),pw.input.value,l.input.checked,x.input.checked)),'cbi-button-positive'))]);
        }
        function draw(){
            if(state.error)throw Error(state.error);
            root.replaceChildren(E('h2',{},[txt('L2TP/Cisco IPsec管理')]),live);
            update(state);
            if(!write)root.append(E('p',{},[txt('仅供查看，管理操作需要 HTTPS 和写权限。')]));
            if(write&&state.stockIdle)root.append(flex(E('p',{},[txt('系统自带的 xl2tpd 已启用。若没有其他 L2TP 业务，请先释放端口。')]),
                btn('释放系统 L2TP 端口',()=>ui.showModal('停用系统 xl2tpd',[E('p',{},[txt('确认没有其他服务使用 xl2tpd。将停止系统实例并关闭它的开机自启。')]),flex(btn('取消',close),btn('确认停用',()=>apply(()=>api.releasePort())))]))));
            root.append(E('h3',{},[txt('用户与协议权限')]));
            if(write)root.append(btn('新增用户',()=>edit()));
            const body=E('tbody');
            for(const u of state.users||[]){
                const ops=write?flex(btn('编辑',()=>edit(u)),btn('删除',()=>ui.showModal('删除用户',[
                    E('p',{},[txt('确认删除 '+u.name+'？')]),flex(btn('取消',close),btn('确认删除',()=>apply(()=>api.remove(u.name)),'cbi-button-negative'))]))):txt('只读');
                body.append(E('tr',{class:'tr'},[u.name,u.l2tp?'允许':'禁止',u.xauth?'允许':'禁止',ops].map(v=>E('td',{class:'td'},[typeof v==='string'?txt(v):v]))));
            }
            root.append(E('table',{class:'table'},[E('thead',{},[E('tr',{class:'tr'},['用户','L2TP','XAuth','操作'].map(v=>E('th',{class:'th'},[txt(v)])))]),body]));
            const l=toggle('启用 L2TP/IPsec',state.l2tp),x=toggle('启用 Cisco IPsec XAuth',state.xauth);
            const key=secret('预共享密钥 PSK',state.hasPsk?'已设置，留空保留':'至少 24 位');
            const fields=[['监听 IPv4 或设备名','listen'],['下发 DNS','dns'],['L2TP 地址池 /24','lpool'],['XAuth 地址池 /24','xpool']].map(([label,k])=>field(label,state[k]||'','text'));
            const section=E('fieldset',{},[flex(l.node,x.node),flex(...fields.map(v=>v.node)),key.node]);
            section.disabled=!write;
            root.append(E('h3',{},[txt('连接设置')]),section,
                E('p',{},[txt('监听、DNS 和出口由三种协议共用。动态 IP 可填设备名，地址变化时自动重新绑定。地址池须为不重叠的私有 /24。请在初始化向导设置客户端访问权限及出口。')]),
                E('p',{},[txt('PSK 和密码可用字母、数字与 _+@%.,:!=- 。已保存的密钥不会回显。请先添加用户，再启用协议。')]));
            if(write)root.append(btn('应用连接设置',()=>apply(()=>api.configure(l.input.checked,x.input.checked,key.input.value,...fields.map(v=>v.input.value.trim()),state.out||'')),'cbi-button-positive'));
            root.append(E('h3',{},[txt('连接说明与日志')]),
                E('p',{},[txt('DDNS 不可用时可直接连接公网 IPv4。两种协议共用 PSK，另需用户名和密码。上游 NAT 需转发 UDP 500、4500，请勿开放明文 UDP 1701。')]),details);
        }
        draw();
        poll.add(async()=>{if(polling)return;polling=true;try{await refresh();}finally{polling=false;}},5);
        document.addEventListener('visibilitychange',refresh);
        root.addEventListener('ike-show',refresh);
        return root;
    }
});
