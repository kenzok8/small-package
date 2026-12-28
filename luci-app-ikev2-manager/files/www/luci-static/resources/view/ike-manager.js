'use strict';
'require baseclass';
'require rpc';
'require ui';
'require poll';

const api = {};
for (const [method, params] of Object.entries({
    inspect:[], apply:['digest'], server:['host','serial','months'], renew:['name','serial','months','format'], refresh:[], init: ['host'], delete: ['name','serial'], list: [], status: [], issue: ['name','format','months'], export: ['name','format','serial'],
    revoke: ['name','serial'], backup: [], disconnect: ['token']
})) api[method] = rpc.declare({object:'ike.manager', method, params, reject:true});

const text = v => document.createTextNode(String(v ?? ''));
const el = (tag, v, attrs={}) => E(tag, attrs, [text(v)]);
const button = (label, fn, kind='') => el('button',label,{type:'button',class:'btn cbi-button '+kind,click:fn});
const fmt = () => E('select',{class:'cbi-input-select'},[
    el('option','Apple · .mobileconfig',{value:'mobileconfig'}),
    el('option','Windows · .p12',{value:'p12'}),
    el('option','Android strongSwan · .sswan',{value:'sswan'})
]);
function grid(headers,rows) {
    return E('div',{style:'overflow:auto'},[E('table',{class:'table'},[
        E('tr',{class:'tr table-titles'},headers.map(h=>el('th',h,{class:'th'}))),
        ...rows.map(row=>E('tr',{class:'tr'},row.map(c=>E('td',{class:'td'},[c instanceof Node?c:text(c)]))))
    ])]);
}
function size(v) {
    const units=['B','KiB','MiB','GiB','TiB'];
    let n=Number(v),i=0;
    while(n>=1024&&i<units.length-1){n/=1024;i++;}
    return n.toFixed(i?2:0)+' '+units[i];
}
function age(s) {
    return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(v=>String(v).padStart(2,'0')).join(':');
}
function save(result) {
    const bytes=Uint8Array.from(atob(result.data),x=>x.charCodeAt(0));
    const a=document.createElement('a');
    a.download=result.file;
    a.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
function check(result) {
    if(!result || result.error) throw Error(result?.error||'无响应');
    return result;
}
return baseclass.extend({
    handleSave:null, handleSaveApply:null, handleReset:null,
    load() { return Promise.all([api.status(),api.list().catch(()=>({error:'签发端不可达'}))]); },
    render(data) {
        let [state,inventory]=data, busy=false;
        const root=E('div',{}), status=E('div',{}), list=E('div',{}), detail=E('div',{}), banner=E('div',{});
        const secure=location.protocol==='https:';
        const writable=secure && L.hasViewPermission();
        const close=()=>ui.hideModal();
        const cancel=()=>button('关闭',close);
        const actions=(...children)=>E('div',{style:'display:flex;gap:.5rem;flex-wrap:wrap;align-items:center'},children);
        const warn=e=>ui.addNotification(null,el('p',e.message||e),'error');
        let revision=0;
        const refresh=async(full=true)=>{
            const seq=++revision;
            if(full) inventory=await api.list().catch(()=>({error:'签发端不可达'}));
            const next=check(await api.status());
            if(seq!==revision)return;
            state=next;
            draw();
        };
        function modal(title,body,label,fn,danger=false) {
            const go=button(label,async()=>{
                if(busy)return;
                busy=true;revision++; go.disabled=true;
                try {
                    const res=check(await fn());
                    if(title==='全新初始化'||title==='确认离线导入'){location.reload();return;}
                    close();
                    if(res.password) {
                        const controls=[el('p',res.archive?'请下载加密备份。请将恢复密钥与备份分开保管。':'安装时输入下方密码。请将密码与配置文件分开传送，关闭后无法再次查看此密码。'),
                            el('p',res.file||res.archive),el('pre',res.password,{style:'user-select:all;white-space:pre-wrap;overflow-wrap:anywhere'})];
                        if(res.file) controls.push(button(res.archive?'下载备份':'下载加密配置',()=>save(res),'cbi-button-positive'));
                        controls.push(cancel());
                        ui.showModal(res.archive?'保存恢复密钥':'下载客户端配置',controls);
                    } else ui.addNotification(null,el('p',res.loaded?'已核验活动 CRL #'+res.crlNumber+(res.revoked?'，已有会话请单独断开。':'。'):'操作已完成。'),'info');
                    await refresh();
                    root.dispatchEvent(new CustomEvent('ike-changed',{bubbles:true}));
                } catch(e){ warn(e); await refresh().catch(warn); }
                finally {busy=false;go.disabled=false;}
            },danger?'cbi-button-negative':'cbi-button-positive');
            ui.showModal(title,[...body,actions(cancel(),go)]);
        }
        function term(){
            return E('input',{type:'number',class:'cbi-input-text',value:12,min:1,max:120});
        }
        function issue(c) {
            const name=E('input',{placeholder:'例如 Phone-01',maxlength:40,class:'cbi-input-text'});
            const format=fmt();
            const months=term();
            const body=c?[el('p','将使用原私钥重新打包 '+c.name+' 的配置。请只交给该设备的持有人。')]:
                [el('p','设备名使用英文字母、数字、短横线或下划线，以字母或数字开头。每台设备使用独立名称。'),actions(name,el('span','有效月数'),months)];
            modal(c?'导出 '+c.name:'签发客户端证书',[...body,el('p','选择安装格式'),format],c?'生成配置':'签发并生成配置',()=>{
                if(c)return api.export(c.name,format.value,c.serial);
                if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name.value)) throw Error('设备名格式不正确');
                return api.issue(name.value,format.value,+months.value);
            });
        }
        let failuresOnly=false;
        function draw() {
            const known=Array.isArray(state.rows), sessions=known?state.rows:[];
            const online=sessions.filter(s=>!s.pending);
            const clients=inventory.clients||[];
            const cards=[['IKEv2',state.up?'已加载':'未启用'],['在线会话',known?online.length:'—'],['证书总数',inventory.error?'—':clients.length],
                ['已吊销',clients.filter(c=>c.revoked).length],['CRL 序号',inventory.crlNumber]];
            status.replaceChildren(E('div',{style:'display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px;margin:1rem 0'},
                cards.map(([k,v])=>E('div',{style:'border:1px solid #8799aa55;border-radius:8px;padding:14px'},[
                    el('small',k),el('div',v,{style:'font-size:1.35rem;font-weight:600;margin-top:5px'})]))),
                el('h3','在线设备'),!known?el('p','会话状态不可用，请刷新。'):sessions.length?grid(['身份','状态','隧道地址','连接地址','在线时间','上传 / 下载','操作'],sessions.map(s=>[
                    s.name,s.pending?'待确认':'在线',s.ip,s.peer,age(s.age),size(s.rx)+' / '+size(s.tx),writable?button('断开',()=>modal('断开会话',[el('p','断开 '+s.name+' 的当前连接？设备仍然可以重新连接。')],'确认断开',()=>api.disconnect(s.token),true)):'只读'
                ])):el('p','目前没有已建立的 IKEv2 会话。'));
            const items=clients.map(c=>{
                const ops=[];
                if(writable && c.exportable && !c.expired && !c.revoked) ops.push(button('导出',()=>issue(c)));
                if(writable && !c.revoked) ops.push(button('续签',()=>{
                    const months=term(),format=fmt();
                    modal('续签 '+c.name,[el('p','会立即吊销旧证书。设备必须安装新配置。'),actions(el('span','有效月数'),months,format)],'换发并吊销旧证书',()=>api.renew(c.name,c.serial,+months.value,format.value),true);
                }));
                if(writable && c.revoked) ops.push(button('删除',()=>modal('删除 '+c.name,[el('p','永久删除设备证书和私钥，保留吊销记录。')],'确认删除',()=>api.delete(c.name,c.serial),true)));
                if(writable) ops.push(button(c.revoked?'重试同步':'吊销',()=>{
                    const input=E('input',{class:'cbi-input-text',placeholder:c.name});
                    modal(c.revoked?'再次同步吊销记录':'永久吊销证书',[el('p','请输入设备名 '+c.name+' 确认。此操作不会自动断开已有连接。'),input],
                        c.revoked?'同步':'确认吊销',()=>{if(input.value!==c.name) throw Error('设备名不一致');return api.revoke(c.name,c.serial);},true);
                }));
                const days=Math.ceil((Date.parse(c.expires)-Date.now())/86400000);
                const matches=s=>s.name===c.name||s.name==='CN='+c.name;
                return [c.name,c.serial,c.expires,c.revoked?'已吊销':!c.exportable?'无私钥 · 不可导出':c.expired?'已过期':days<=30?'即将过期':'有效',
                    !known?'未知':online.some(matches)?'在线':sessions.some(matches)?'待确认':'离线',actions(...ops)];
            });
            list.replaceChildren(el('h3','客户端证书'),inventory.error?el('p',inventory.error):grid(['设备','序列号','有效期至','证书状态','连接','操作'],items));
            detail.replaceChildren(el('h3','签发与网络配置'),grid(['项目','当前值'],[
                ['本地 CRL 序号',inventory.crlNumber],['下次更新期限',inventory.nextUpdate],['服务器',inventory.host],['CA 有效期',inventory.caExpiry],
                ['服务端证书有效期',inventory.serverExpiry],['地址池',state.pool],['VPN DNS',state.dns]]),
                el('h4','CA SHA-256'),el('pre',inventory.fingerprint),el('h4','路由器吊销列表'),el('pre',state.crl),
                el('h4','证书操作记录 · UTC'),el('pre',(inventory.events||[]).slice().reverse().join('\n')||'暂无记录'),
                el('h4','PKI 操作与故障 · 系统日志'),
                button(failuresOnly?'显示全部记录':'只看失败记录',()=>{failuresOnly=!failuresOnly;draw();}),
                el('pre',(state.audit||'').split('\n').filter(line=>!failuresOnly||/result=failed|check failed/.test(line)).reverse().join('\n').trim()||'暂无记录'),
                el('h4','近期连接记录 · 路由器时间'),el('pre',state.log||'暂无记录'));
            for(const pre of detail.querySelectorAll('pre')) pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:18rem;overflow:auto';
            banner.replaceChildren(el('small','状态更新于 '+new Date().toLocaleTimeString()+' · 每 5 秒刷新 · 待确认会话不计入在线'));
            if(state.pending) banner.append(el('p','CRL 加载尚未确认，已吊销的证书可能仍能连接。维护服务将自动重试。',{class:'alert-message warning'}));
        }
        const tools=[button('刷新',()=>refresh().catch(warn))];
        if(writable && inventory.initialized===false) tools.push(button('初始化本地 CA',()=>{
            const host=E('input',{placeholder:'域名或固定公网 IPv4',class:'cbi-input-text'});
            modal('全新初始化',[el('p','仅创建证书。建议先使用 VPN 初始化向导配置网络。迁移旧设备请先离线导入，切勿新建 CA。'),host],'创建 CA 和服务器证书',()=>api.init(host.value.trim()));
        }));
        if(writable && inventory.initialized===false) tools.push(button('离线迁移或恢复',async()=>{
            try {
                const v=check(await api.inspect());
                modal('确认离线导入',[el('p','核对签发端已停写，确认这是最新的完整吊销列表。导入后请清理临时文件。'),
                    el('p',v.host+' · CRL #'+v.crlNumber+' · '+(Array.isArray(v.clients)?v.clients.length:v.clients)+' 台设备'),
                    el('p','CA SHA-256 '+v.fingerprint,{style:'overflow-wrap:anywhere'}),
                    grid(['设备','序列号','状态'],(Array.isArray(v.clients)?v.clients:[]).map(c=>[c.name,c.serial,c.revoked?'已吊销':c.exportable?'可导出':'无私钥']))],
                    '确认导入',()=>api.apply(v.digest),true);
            }catch(e){warn('请先按说明将离线包放入 /tmp/ike-pki-import/bundle。'+e.message);}
        }));
        if(writable && inventory.initialized) tools.push(button('刷新 CRL',()=>modal('检查并加载 CRL',[el('p','剩余有效期不足两天时自动续期。')],'加载',()=>api.refresh())),button('服务器证书',()=>{
            const host=E('input',{value:inventory.host,class:'cbi-input-text'}),months=term();
            const impact=el('p','',{'aria-live':'polite'});
            function updateImpact() {
                const next=host.value.trim();
                impact.textContent=!next ? '请填写域名或固定公网 IPv4。' :
                    next.toLowerCase()===inventory.host.toLowerCase() ?
                    '服务器地址未变，现有客户端无需操作。' :
                    '请重新导出并安装客户端配置文件';
            }
            host.addEventListener('input',updateImpact);
            updateImpact();
            modal('更换服务器证书',[el('p','填写域名或固定公网 IPv4。'),actions(host,el('span','有效月数'),months),impact],'确认换发',()=>api.server(host.value.trim(),inventory.serverSerial,+months.value),true);
        }),button('新增设备',()=>issue(),'cbi-button-positive'),button('加密备份',()=>modal('加密备份所有协议',
            [el('p','备份包含三种协议配置、证书、私钥、PSK、账号与权限。请下载加密文件，恢复密钥只显示一次。')],'创建加密备份',()=>api.backup())));
        root.append(el('h2','IKEv2 VPN 管理'),actions(...tools),banner);
        if(!secure)root.append(el('p','当前为 HTTP，只提供查看。请使用 HTTPS 登录 LuCI 后管理证书。'));
        root.append(status,list,detail);
        draw();
        let polling=false;
        const tick=async()=>{
            if(busy||polling||document.hidden||!root.isConnected||root.closest('[hidden]'))return;
            polling=true;
            try{await refresh(false);}
            catch(e){state.rows=null;draw();banner.replaceChildren(text('状态刷新失败，请检查登录状态。'));}
            finally{polling=false;}
        };
        poll.add(tick,5);
        document.addEventListener('visibilitychange',tick);
        root.addEventListener('ike-show',tick);
        return root;
    }
});
