/* Landing page interactions use fixed examples only. No editor or account state. */
(() => {
  'use strict';
  const home=document.getElementById('fact-home');
  if(!home)return;
  const $=selector=>home.querySelector(selector);
  const examples={
    resume:['실무 경험을 ','축적했습니다','쌓았습니다','.'],
    blog:['입장권은 ','사전에 미리','미리',' 구매했어요.'],
    slides:['문의 건수가 ','감소하였습니다','줄었습니다','.'],
    paper:['자료를 ','수집한 후 분석을 실시하였다','수집해 분석하였다','.']
  };
  const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)') || {matches:true};
  const gsap=window.gsap;
  const trigger=window.ScrollTrigger;
  if(gsap && trigger)gsap.registerPlugin(trigger);
  let scene=null, swap=null;
  const tabs=Array.from(home.querySelectorAll('[data-example]'));
  function choose(tab){
    if(tab.getAttribute('aria-pressed')==='true')return;
    const [prefix,before,after,tail]=examples[tab.dataset.example];
    for(const b of tabs)b.setAttribute('aria-pressed',String(b===tab));
    const copy=home.querySelectorAll('.fa-pair p');
    swap?.revert();
    copy.forEach((p,i)=>{
      const change=document.createElement('span');
      change.textContent=i?after:before;
      p.replaceChildren(prefix,change,tail);
    });
    if(gsap&&!reduced.matches){
      swap=gsap.context(()=>{
        gsap.from(copy,{opacity:0.4,y:6,duration:.32,stagger:.11,ease:'power2.out',clearProps:'opacity,transform'});
        gsap.fromTo('.fa-pair span',{'--ink':0},{'--ink':1,duration:.35,stagger:.22,ease:'power2.inOut'});
        gsap.fromTo('.fa-arrow path',{strokeDashoffset:148},{strokeDashoffset:0,duration:.47,ease:'power2.inOut'});
      },home);
    }
  }
  tabs.forEach((tab,i)=>{
    tab.addEventListener('click',()=>choose(tab));
    tab.addEventListener('keydown',event=>{
      const dest={ArrowLeft:(i+tabs.length-1)%tabs.length,ArrowRight:(i+1)%tabs.length,Home:0,End:tabs.length-1}[event.key];
      if(typeof dest!=='number')return;
      event.preventDefault();tabs[dest].focus();choose(tabs[dest]);
    });
  });
  const friends=Array.from(home.querySelectorAll('.fa-friend'));
  function showTip(target){
    for(const button of friends)button.setAttribute('aria-expanded',String(button===target));
  }
  home.addEventListener('keydown',e=>{
    if(e.key==='Escape')showTip(null);
  });
  home.addEventListener('focusout',e=>{
    if(e.target.matches('.fa-friend'))showTip(null);
  });
  home.addEventListener('click',e=>{
    const friend=e.target.closest('.fa-friend');
    showTip(friend?.getAttribute('aria-expanded')==='false'?friend:null);
  });

  const hero=$('.fa-hero'), motion=$('.fa-motion');
  let paused=false;

  // Jump cues use seconds, and horizontal destinations as fractions of the paper width.
  // Both tracks return to their origin on the last landing, without sliding between hops.
  const leftSteps=[
    [1.10,.029,.44], [1.62,.042,.31], [2.03,.038,.17],
    [3.86,.005,.56], [4.53,-.009,.32], [4.92,0,.22],
    [7.15,.028,.45], [7.73,.009,.32], [8.14,0,.21]
  ];
  const rightSteps=[
    [.26,-.033,.52], [.86,-.048,.33], [1.28,-.04,.20],
    [2.98,-.009,.46], [3.55,0,.27], [5.48,-.026,.51],
    [6.09,-.038,.29], [6.52,-.038,.18], [8.27,0,.49], [8.86,0,.24]
  ];

  function playChecks(){
    const stage=$('.fa-art'), copy=$('.fa-copy'), cta=$('.fa-copy .fa-go');
    function actor(selector,steps){
      const node=$(selector);
      return {node,steps,time:0,plush:node.querySelector('.fa-plush'),shade:node.querySelector('.fa-shadow'),
        button:node.querySelector('button'),held:false};
    }
    const left=actor('.fa-left',leftSteps), right=actor('.fa-right',rightSteps), runner=actor('.fa-runner');
    const cast=[left,right,runner];
    let width, narrow, clearance, buttonEdge, runnerX, runnerY, clock=0, active=false, visible=true;
    const clamp=x=>Math.max(0,Math.min(1,x));
    function measure(){
      width=stage.clientWidth;
      narrow=window.matchMedia('(max-width: 680px)').matches;
      clearance=hero.clientHeight-copy.offsetTop-cta.offsetTop-cta.offsetHeight;
      buttonEdge=Math.min(.29,cta.offsetWidth/(2*width||1)+.045);
      runnerX=runner.node.offsetLeft;
      runnerY=stage.clientHeight-runner.node.offsetTop-runner.node.offsetHeight;
      for(const part of cast){
        part.height=part.node.offsetHeight;
        part.lean=parseFloat(getComputedStyle(part.node).getPropertyValue('--lean'))||0;
      }
      draw(0);
    }
    // The character moves as one rigid object. The projected shadow stays on the paper.
    function place(part,x,y,lift,angle,depth=1){
      if(part.x===x && part.y===y && part.lift===lift && part.angle===angle && part.depth===depth)return;
      Object.assign(part,{x,y,lift,angle,depth});
      const distance=clamp(lift/(part.height*.46||1));
      part.node.style.transform='translate3d(calc(-50% + '+x.toFixed(2)+'px),'+y.toFixed(2)+'px,0)';
      part.plush.style.transform='translate3d(0,'+(-lift).toFixed(2)+'px,0) rotate('+(part.lean+angle).toFixed(2)+'deg) scale('+depth.toFixed(3)+')';
      part.shade.style.transform='scale('+(depth*(1-distance*.36)).toFixed(3)+')';
      part.shade.style.opacity=(1-distance*.77).toFixed(2);
    }
    function jump(part,delta){
      let x=0, lift=0, tilt=0, airborne=false;
      for(const [start,end,duration] of part.steps){
        const phase=(part.time-start)/duration;
        const sign=end===x?1:Math.sign(end-x);
        if(phase<0){
          // Lean into the take-off without moving the contact point.
          if(phase>-.24)tilt=-sign*4*Math.sin(-phase*Math.PI/.24);
          break;
        }
        if(phase<1){
          airborne=true;
          x+=(end-x)*phase;
          const t=phase*duration;
          lift=.5*1.74*width*t*(duration-t);
          tilt=sign*Math.sin(Math.PI*phase)*(10-5*phase);
          break;
        }
        x=end;
        const landed=(phase-1)*duration;
        if(landed<.16)tilt=-sign*3.6*Math.sin(landed*Math.PI/.16);
      }
      const dx=x*width*(narrow?1.6:width<900 ? 0.62 : 1);
      const slope=part===left ? 0.16 : -0.27;
      place(part,dx,dx*slope,lift,tilt);
      if(airborne || !(part.held||part.button.getAttribute('aria-expanded')==='true')){
        part.time=(part.time+delta)%10;
      }
    }
    // The small check follows the curve of the page. Its route dips below the CTA
    // and recedes in depth near the middle, even when text wraps or the font changes.
    function run(){
      const period=5, count=narrow?5:9, step=narrow ? 0.55:.42;
      const elapsed=clock%period;
      const progress=Math.min(count,Math.max(0,(elapsed-.58)/step));
      const p=progress/count;
      const forward=clock<period;
      const x=forward?p:1-p;
      const screenX=narrow ? 0.105+.80*x:.072+.829*x;
      // Ease continuously between the foreground banks and the lower center path.
      const u=clamp((Math.abs(screenX-.5)-buttonEdge)/(.42-buttonEdge));
      const edge=u*u*(3-2*u);
      const base=width*(narrow ? .013+.028*edge : .005+.037*edge);
      const room=Math.max(0,clearance-.005*width-12);
      const centerDepth=Math.min(.49,room*.66/(runner.height||1));
      const centerJump=Math.min(.016*width,room*.28);
      const depth=narrow ? .95 : centerDepth+(1-centerDepth)*edge;
      const height=narrow ? width*.065 : centerJump+(width*.038-centerJump)*edge;
      const t=progress%1;
      const lift=4*t*(1-t)*height;
      const direction=forward?1:-1;
      place(runner,screenX*width-runnerX,runnerY-base,lift,
        Math.sin(t*Math.PI)*direction*15-6,depth);
    }
    function draw(delta){
      if(!width)return;
      clock=(clock+delta)%10;
      jump(left,delta);jump(right,delta);run();
    }
    function tick(time,ms){draw(Math.min(ms,65)/1000);}
    function sync(){
      const play=visible&&!document.hidden&&!paused;
      if(play===active)return;
      active=play;
      if(play)gsap.ticker.add(tick);
      else gsap.ticker.remove(tick);
    }
    function renderControl(){
      motion.classList.toggle('paused',paused);
      motion.setAttribute('aria-label',paused?'캐릭터 움직임 재생':'캐릭터 움직임 멈추기');
      sync();
    }
    function toggle(){paused=!paused;renderControl();}
    const events=new AbortController(), options={signal:events.signal};
    for(const part of [left,right]){
      part.button.addEventListener('pointerenter',e=>{part.held=e.pointerType==='mouse';},options);
      part.button.addEventListener('pointerleave',()=>{part.held=false;},options);
    }
    const resize=new ResizeObserver(measure);
    resize.observe(hero);resize.observe(cta);
    const observer=new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;sync();});
    observer.observe(hero);
    document.addEventListener('visibilitychange',sync,options);
    motion.addEventListener('click',toggle,options);
    motion.hidden=false;
    measure();renderControl();
    return ()=>{
      events.abort();observer.disconnect();resize.disconnect();
      gsap.ticker.remove(tick);
      for(const {node,plush,shade} of cast){
        node.style.removeProperty('transform');plush.style.removeProperty('transform');
        shade.style.removeProperty('transform');shade.style.removeProperty('opacity');
      }
      motion.hidden=true;
    };
  }
  function animate(){
    scene?.revert();
    swap?.revert();
    if(home.hidden||!gsap||reduced.matches)return;
    scene=gsap.context(()=>{
      gsap.timeline({defaults:{ease:'power3.out'}})
        .from('.fa-copy h1>span',{y:20,opacity:.4,duration:.6,stagger:.09})
        .from('.fa-art',{opacity:.45,duration:.72},0)
        .from('.fa-stroke path',{strokeDashoffset:990,ease:'power2.inOut',duration:.96},.23)
        .from('.fa-flight',{opacity:0,duration:.55},.35)
        .from('.fa-trail',{strokeDashoffset:140,duration:2,ease:'power1.out'},.35)
        .from('.fa-copy p,.fa-copy .fa-go',{y:12,opacity:.65,duration:.54,stagger:.1},.16);
      if(trigger){
        gsap.fromTo('.fa-pair span',{'--ink':0},{'--ink':1,duration:.5,stagger:.22,ease:'power2.inOut',
          scrollTrigger:{trigger:'.fa-pair',start:'top 92%',once:true}});
        gsap.from('.fa-how li',{y:22,opacity:.5,duration:.55,stagger:.1,clearProps:'opacity,transform',
          scrollTrigger:{trigger:'.fa-how',start:'top 86%',once:true}});
        gsap.to('.fa-trail',{strokeDashoffset:-160,ease:'none',scrollTrigger:{trigger:hero,start:'top top',end:'bottom 5%',scrub:.55}});
      }
      if('ResizeObserver' in window && 'IntersectionObserver' in window)return playChecks();
    },home);
  }
  reduced.addEventListener?.('change',animate);
  window.FactHome={show(visible){
    if(home.hidden===!visible)return;
    home.hidden=!visible;
    showTip(null);
    animate();
  }};
})();
