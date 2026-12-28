'use strict';
'require view';

const pages=[
    ['setup','初始化向导','ike-setup'],
    ['manager','IKEv2 管理','ike-manager'],
    ['compat','L2TP/Cisco IPsec管理','ike-compat']
];
const message=value=>document.createTextNode(value);
return view.extend({
    handleSave:null,handleSaveApply:null,handleReset:null,
    async load(){
        const setup=await L.require('view.ike-setup');
        return setup.load().catch(()=>null);
    },
    render(initial){
        const path=location.pathname.split('/').filter(Boolean).pop();
        const fallback=pages.find(p=>p[2]===path)?.[0]||
            (initial?.configured||initial?.initialized?'manager':'setup');
        const bar=E('ul',{class:'cbi-tabmenu',role:'tablist','aria-label':'IPsec VPN',
            style:'display:flex;flex-wrap:wrap;gap:.25rem'});
        const root=E('div',{},[bar]);
        const tabs=new Map();
        let active;
        async function mount(tab){
            if(tab.loading)return;
            const pane=tab.pane;
            if(tab.ready){
                pane.firstElementChild.dispatchEvent(new Event('ike-show'));
                return;
            }
            tab.loading=true;
            pane.replaceChildren(message('正在加载…'));
            try{
                const module=await L.require('view.'+tab.path);
                const data=tab.key==='setup'&&initial?initial:await module.load();
                if(tab.key==='setup')initial=null;
                const panel=await module.render(data);
                pane.replaceChildren(panel);
                tab.ready=true;
            }catch(e){
                pane.replaceChildren(message('加载失败，请重试。 '),E('button',{
                    type:'button',class:'btn',click:()=>mount(tab)
                },[message('重新加载')]));
            }finally{tab.loading=false;}
        }
        function show(){
            const key=location.hash.slice(1);
            active=tabs.get(key)||tabs.get(fallback);
            for(const tab of tabs.values()){
                const selected=active===tab;
                tab.li.className=selected?'cbi-tab':'cbi-tab-disabled';
                tab.link.setAttribute('aria-selected',String(selected));
                tab.link.tabIndex=selected?0:-1;
                tab.pane.hidden=!selected;
                tab.pane.style.display=selected?'':'none';
            }
            mount(active);
        }
        for(const [i,[key,title,path]] of pages.entries()){
            const id='ipsec-'+key;
            const link=E('a',{href:'#'+key,id,role:'tab','aria-controls':id+'-panel'},[message(title)]);
            const li=E('li',{role:'presentation'},[link]);
            const pane=E('div',{id:id+'-panel',role:'tabpanel','aria-labelledby':id});
            const tab={key,path,link,li,pane};
            tabs.set(key,tab);
            link.addEventListener('click',ev=>{
                if(ev.ctrlKey||ev.metaKey||ev.shiftKey||ev.altKey)return;
                ev.preventDefault();
                if(active===tab)return;
                history.pushState(null,'','#'+key);
                show();
            });
            link.addEventListener('keydown',ev=>{
                const n={ArrowLeft:(i+pages.length-1)%pages.length,ArrowRight:(i+1)%pages.length,Home:0,End:pages.length-1}[ev.key];
                if(n==null)return;
                ev.preventDefault();
                const next=tabs.get(pages[n][0]).link;
                next.click();
                next.focus();
            });
            bar.append(li);
            root.append(pane);
        }
        const wizard=tabs.get('setup');
        wizard.pane.addEventListener('input',()=>{wizard.dirty=true;});
        root.addEventListener('ike-changed',()=>{
            initial=null;
            if(!wizard.dirty)wizard.ready=false;
        });
        window.addEventListener('popstate',show);
        show();
        return root;
    }
});
