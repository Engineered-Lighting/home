(() => {
  const DS=window.HomeDS;
  const {useEffect,useLayoutEffect,useRef,useState}=React;
  const replies=new Set(['home','assistant','external']);
  function clock(time) {
    if(typeof time!=='string')return null;
    const m=/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time);
    if(!m || +m[1]>23 || +m[2]>59 || +(m[3]||0)>59)return null;
    return {minutes:+m[1]*60 + +m[2] + +(m[3]||0)/60,label:m[1].padStart(2,'0')+':'+m[2]};
  }
  function transcriptRows(groups) {
    const rows=[];
    for(const group of groups||[]) {
      let evidence=[];
      for(const event of group.events||[]) {
        if(['thinking','diag'].includes(event.kind))continue;
        // Tool arguments can contain private entity data. The regular Why view
        // owns those details. The transcript discloses only a tool's reported name.
        if(event.kind==='tool'){if(event.name)evidence.push(event);continue;}
        let kind=event.kind==='user'?'owner':replies.has(event.kind)?'reply':'rich';
        if(!event.text && kind==='owner')continue;
        rows.push({id:event.id,kind,event,group,evidence:kind==='reply'?evidence:[]});
        if(kind==='reply')evidence=[];
      }
      // A tool-only turn has no answer to attach to yet. Keep its original
      // presentation available in a disclosure until the answer arrives.
      if(evidence.length)rows.push({id:evidence[0].id,kind:'tools',event:evidence[0],group,evidence});
    }
    let previous=null;
    return rows.map((row,index)=>{
      const time=clock(row.event.time);
      const delta=time && previous?(time.minutes-previous.minutes+1440)%1440:null;
      const stamp=time && (!previous || delta>=10);
      if(time)previous=time;
      return {...row,time,stamp,gap:index===0?0:stamp?24:row.kind==='owner'?
        (rows[index-1].kind==='owner'?4:24):12};
    });
  }
  function Evidence({event,tools,onWhy,only=false}) {
    const seconds=Number.isFinite(event.thoughtMs) && event.thoughtMs>=0?Math.round(event.thoughtMs/1000):null;
    const why=!!(event.convId && onWhy);
    if(seconds==null && !tools.length && !why)return null;
    return <details className="den-chat-evidence"><summary>
      {seconds!=null?'Thought for '+seconds+' s':only?'Tool details':'Reply details'} <span aria-hidden="true">›</span>
    </summary>
      {seconds!=null && !tools.length && !why && <p>First reply text after {(event.thoughtMs/1000).toLocaleString(undefined,{maximumFractionDigits:1})} s</p>}
      {tools.map(tool=><p key={tool.id}>{tool.name}{typeof tool.status==='string'?' · '+tool.status:''}</p>)}
      {why && <button type="button" className="den-chat-link" onClick={()=>onWhy(event.convId,event)}>Routing and tools <span aria-hidden="true">›</span></button>}
    </details>;
  }
  function useReadingPosition({viewport,content,active,sessionKey,anchor,setAnchor,rows}) {
    const memory=useRef(null),latestKey=useRef(null),lastOwner=useRef(null);
    const notify=useRef(setAnchor);notify.current=setAnchor;
    const currentAnchor=()=>{
      const el=viewport.current;
      if(!el || !el.clientHeight)return memory.current;
      const remaining=Math.max(0,el.scrollHeight-el.clientHeight-el.scrollTop);
      el.style.setProperty('--den-fade-start',Math.min(24,Math.max(0,el.scrollTop))+'px');
      el.style.setProperty('--den-fade-end',Math.min(24,remaining)+'px');
      if(remaining<=24)return {latest:true};
      const top=el.getBoundingClientRect().top;
      const item=[...el.querySelectorAll('[data-chat-message]')].find(node=>node.getBoundingClientRect().bottom>top);
      return item?{latest:false,id:item.dataset.chatMessage,offset:item.getBoundingClientRect().top-top}:memory.current;
    };
    const restore=()=>{
      const el=viewport.current;
      if(!el?.clientHeight)return;
      const saved=memory.current;
      if(!saved || saved.latest)el.scrollTop=el.scrollHeight;
      else {
        const item=[...el.querySelectorAll('[data-chat-message]')].find(node=>node.dataset.chatMessage===String(saved.id));
        if(item)el.scrollTop+=item.getBoundingClientRect().top-el.getBoundingClientRect().top-saved.offset;
      }
      currentAnchor();
    };
    useLayoutEffect(()=>{
      if(latestKey.current!==sessionKey){latestKey.current=sessionKey;memory.current=anchor||{latest:true};lastOwner.current=null;}
      if(!active)return;
      const owner=rows.findLast(row=>row.kind==='owner')?.id;
      if(lastOwner.current && owner!==lastOwner.current && rows.at(-1)?.id===owner)memory.current={latest:true};
      lastOwner.current=owner;restore();
    });
    useEffect(()=>{
      const el=viewport.current,node=content.current;
      if(!el || !node || !active)return;
      const scroll=()=>{const a=currentAnchor();if(a){memory.current=a;notify.current?.(a);}};
      const observer=new ResizeObserver(restore);observer.observe(el);observer.observe(node);
      el.addEventListener('scroll',scroll,{passive:true});
      return ()=>{observer.disconnect();el.removeEventListener('scroll',scroll);};
    },[active,sessionKey]);
    return event=>{
      if(event.target!==viewport.current || event.altKey || event.metaKey || event.ctrlKey)return;
      const el=viewport.current,range=el.clientHeight-40;
      const move={ArrowUp:-40,ArrowDown:40,PageUp:-range,PageDown:range};
      if(event.key in move){event.preventDefault();el.scrollTop+=move[event.key];}
      else if(event.key==='Home' || event.key==='End'){event.preventDefault();el.scrollTop=event.key==='Home'?0:el.scrollHeight;}
    };
  }
  function phaseOf(event) {
    if(event.replyPhase)return event.replyPhase;
    if(event.stopped)return 'stopped';
    if(event.streaming)return event.text?'streaming':'asking';
    return 'done';
  }
  function Reply({row,latest,onStop,onRetry,onNavigate,onWhy,getLinks,receiptFor,size,active,busy}) {
    const e=row.event,phase=phaseOf(e),waiting=phase==='asking',streaming=phase==='streaming';
    const delayedWait=DS.useDelayedBusy(waiting && active,{hold:true});
    const wait=active && delayedWait && (waiting || streaming || phase==='done');
    const links=phase==='done' && !wait?(getLinks?.(e)||[]):[];
    const receipt=receiptFor?.(e);
    useEffect(()=>{
      if(!receipt?.onHold)return;
      receipt.onHold(!active,'hidden');return ()=>receipt.onHold(false,'hidden');
    },[active,e.id,receipt?.onHold]);
    const fault=phase==='noReply' || phase==='cutOff';
    const stop=latest && !!onStop && (streaming || waiting && wait);
    const retry=latest && fault && !!onRetry && !busy;
    return <>
      {!wait && e.text && <div className="den-chat-reply-text">{e.text}</div>}
      {wait && <div className="den-chat-wait"><DS.Status text="Waiting for a reply…" tone="muted" glyph="busy" size={size}/></div>}
      {links.length>0 && <div className="den-chat-links">{links.map((link,i)=><button type="button" key={link.label+i} className="den-chat-link"
        onClick={event=>onNavigate?.(link.page,event.currentTarget)}>{link.label} <span aria-hidden="true">›</span></button>)}</div>}
      {e.kind==='external' && <p className="den-chat-caption">{typeof e.providerName==='string'?'From '+e.providerName:'From an external provider'}</p>}
      {phase==='done' && !wait && <Evidence event={e} tools={row.evidence} onWhy={onWhy}/>}
      {stop && <div className="den-chat-reply-control"><DS.Button kind="ghost" size="inline" layout={size} label="Stop"
        shortcut="Meta+Period Control+Period" onPress={event=>{
        const chat=event.currentTarget.closest('.den-chat');onStop(e);
        chat?.querySelector('[data-den-chat-composer] textarea')?.focus({preventScroll:true});
      }}/></div>}
      {phase==='stopped' && <div className="den-chat-reply-control" data-first={!e.text || undefined}>
        <span className="den-chat-stopped">Stopped</span></div>}
      {fault && <div className="den-chat-line" data-first={!e.text || undefined}><DS.Status
        text={phase==='noReply'?'No reply':'Couldn’t finish'} tone="wrong" glyph="offline"
        action={retry?'retry':'none'} onAction={()=>onRetry?.(e)} size={size}/></div>}
      {receipt && <div className="den-chat-line"><DS.Status {...receipt} size={size}/></div>}
    </>;
  }
  function DenChatTranscript({groups=[],active=true,busy=false,activeTurnKey,sessionKey='den',anchor,setAnchor,onStop,onRetry,onWhy,
    onNavigate,getLinks,receiptFor,renderRich,historyControl,notice,region,onRetryHistory,onAnnounce,scrollRef,size='desktop'}) {
    const viewport=useRef(null),content=useRef(null),seen=useRef({key:null,final:null});
    const rows=transcriptRows(groups),last=rows.at(-1);
    const pending=busy && (!last || last.kind==='owner' || last.kind==='tools') &&
      !rows.some(row=>row.kind==='reply' && row.event.turnKey===activeTurnKey && ['asking','streaming'].includes(phaseOf(row.event)));
    const pendingId='pending-'+(activeTurnKey || last?.id || '');
    const visibleRows=pending?rows.concat({id:pendingId,kind:'reply',gap:12,evidence:[],
      event:{id:pendingId,turnKey:activeTurnKey,replyPhase:'asking'}}):rows;
    // A tool may split one turn into several replies. Keep each slot's React identity
    // when its provisional row is filled by the first chunk from that same request.
    const replyCounts=new Map();
    const keyScroll=useReadingPosition({viewport,content,active,sessionKey,anchor,setAnchor,rows});
    const regionText={loading:'Loading messages…',failed:'Couldn’t load messages',cleared:'Conversation cleared',restored:'Conversation restored'}[region];
    const [spoken,speak]=useState('');
    useEffect(()=>{
      if(!active || !busy || !onStop)return;
      const key=e=>{if((e.metaKey || e.ctrlKey) && e.key==='.' && !e.repeat) {
        e.preventDefault();e.stopPropagation();onStop(last?.event);
        viewport.current?.closest('.den-chat')?.querySelector('[data-den-chat-composer] textarea')?.focus({preventScroll:true});
      }};
      window.addEventListener('keydown',key,true);
      return ()=>window.removeEventListener('keydown',key,true);
    },[active,busy,onStop,last?.id]);
    useEffect(()=>{
      const id=last?.id,phase=last && phaseOf(last.event),signature=id+'|'+phase+'|'+region;
      if(seen.current.key!==sessionKey){seen.current={key:sessionKey,final:signature};return;}
      if(seen.current.final===signature)return;seen.current.final=signature;
      const speaker=last?.event.kind==='external'?last.event.providerName||'External reply':'Qwen';
      const message=regionText || (last?.kind==='owner'?'Sent':last?.kind==='reply'?
        ({done:active?speaker+': '+last.event.text:'New reply in Chat',stopped:'Stopped',noReply:'No reply from '+speaker,cutOff:'Couldn’t finish'})[phase]:null);
      if(message){if(onAnnounce)onAnnounce(message,phase);else speak(message);}
    },[sessionKey,last?.id,last && phaseOf(last.event),region,active]);
    const setViewport=node=>{viewport.current=node;if(typeof scrollRef==='function')scrollRef(node);else if(scrollRef)scrollRef.current=node;};
    const ScrollArea=window.BaseUI.ScrollArea;
    return <ScrollArea.Root className="den-chat-transcript" data-size={size}>
      <ScrollArea.Viewport className="den-chat-viewport" ref={setViewport} style={{overflowY:'auto',overflowX:'hidden'}}
        role="log" aria-label="Conversation" aria-live="off" tabIndex={0} onKeyDown={keyScroll}>
        <ScrollArea.Content className="den-chat-content" ref={content}>
          {historyControl}{notice}
          {visibleRows.map((row,i)=>{
            let key=row.id;
            if(row.kind==='reply' && row.event.turnKey){
              const turn=row.event.turnKey,index=replyCounts.get(turn)||0;
              replyCounts.set(turn,index+1);key='reply:'+turn+':'+index;
            }
            const working=row.kind==='reply' && ['asking','streaming'].includes(phaseOf(row.event));
            return <React.Fragment key={sessionKey+'|'+key}>
            {row.stamp && <div aria-hidden="true" className="den-chat-clock" style={{marginTop:i?24:0}}>{row.time.label}</div>}
            <div data-chat-message={row.id} data-chat-kind={row.kind} className={'den-chat-message den-chat-'+row.kind} aria-busy={working || undefined}
              style={{marginTop:row.stamp?12:row.gap}}>
              <span className="ds-den-visually-hidden">{row.kind==='owner'?'You':row.kind==='reply'?row.event.kind==='external'?'External reply':'Qwen':''}{row.time?' '+row.time.label:''}</span>
              {row.kind==='owner'?row.event.text:row.kind==='reply'?
                <Reply {...{row,latest:i===visibleRows.length-1,onStop,onRetry,onNavigate,onWhy,getLinks,receiptFor,size,active,busy}}/>:
                row.kind==='tools'?<Evidence event={row.event} tools={row.evidence} onWhy={onWhy} only/>:
                renderRich?.({...row.group,events:[row.event],time:row.event.time})}
            </div>
          </React.Fragment>;})}
          {regionText && <div className="den-chat-region"><DS.Status text={regionText} tone={region==='failed'?'wrong':'muted'}
            glyph={region==='loading'?'busy':'none'} action={region==='failed' && onRetryHistory?'retry':'none'} onAction={onRetryHistory} size={size}/></div>}
        </ScrollArea.Content>
      </ScrollArea.Viewport>
      {!onAnnounce && <span aria-live="polite" aria-atomic="true" className="ds-den-visually-hidden">{spoken}</span>}
    </ScrollArea.Root>;
  }
  Object.assign(DS,{DenChatTranscript,denChatRows:transcriptRows});
})();
