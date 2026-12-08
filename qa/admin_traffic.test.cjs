const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const script=fs.readFileSync(require('node:path').join(__dirname,'../web_starter/static/traffic.js'),'utf8');
test('anonymous traffic is opt-in, whitelists fields, distinguishes auth stage and stops on withdrawal',async()=>{
 const events=[], listeners={}, win={},input={checked:false,addEventListener:(name,fn)=>listeners[name]=fn}, label={hidden:true,querySelector:()=>input};
 const env={window:{HWTServiceHealth:Promise.resolve({traffic_collection:true}),HWTAuth:{user:null},addEventListener:(k,v)=>win[k]=v},navigator:{},
 document:{getElementById:()=>label,referrer:'',addEventListener:(k,v)=>listeners[k]=v},location:{search:'?utm_source=personal_value',hash:'#editor'},URLSearchParams,crypto:{randomUUID:()=>'opaque'},
 fetch:async(path,options)=>{assert.equal(path,'/api/traffic/events');assert.equal(options.credentials,'omit');events.push(JSON.parse(options.body));}};
 await vm.runInNewContext(script,env);assert.equal(events.length,0);assert.equal(label.hidden,false);
 input.checked=true;listeners.change();assert.equal(events[0].source,'other_campaign');assert.equal(events[0].stage,'guest');
 env.window.HWTAuth.user={uid:'secret'};listeners.click({target:{closest:()=>({id:'review',tagName:'BUTTON'})}});
 assert.equal(events[1].action,'review');assert.equal(events[1].stage,'member');assert.deepEqual(Object.keys(events[1]).sort(),['action','route','session','source','stage']);
 win['hwt-insights']({detail:{state:'reviewed'}});win['hwt-insights']({detail:{state:'reviewed'}});assert.equal(events.length,3);
 input.checked=false;listeners.change();win.hashchange();assert.equal(events.length,3);
});
