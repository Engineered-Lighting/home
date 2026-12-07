(() => {
  const DS = window.HomeDS;
  const { useState, useRef, useEffect, useLayoutEffect } = React;
  const { Drawer, Tabs, Menu } = window.BaseUI;

  function layout(width, height, safeTop = 0, safeBottom = 0) {
    const short = height < 500 && width >= 568;
    const sheet = !short && (width < 760 || (width < 1280 && height > width));
    const tablet = sheet && width >= 760;
    const band = sheet ? 'phone' : short || width < 1280 ? 'narrow' : 'desktop';
    const full = safeTop + 68;
    const roomHeight = width * 287 / 390;
    const half = Math.min(height * 0.55, full + roomHeight + 8);
    const roomTop = (safeTop + 124 + height - safeBottom - 68) / 2 - 143 * width / 390;
    const lift = -Math.max(0, Math.min(roomTop - full, roomTop + roomHeight + 8 - half));
    return { band, tablet, sheet, full, half, height, lift, width: sheet ? width : band === 'desktop' ? 380 : 340 };
  }
  function release(g, from, position, travel, velocity, cancelled = false) {
    if (!cancelled && Math.abs(travel) < 24) return from;
    const stops = cancelled || from === 'full' ? ['full','half'] : ['full','half','closed'];
    const projected = position + (cancelled ? 0 : velocity * 499);
    const y = name => name === 'closed' ? g.height : g[name];
    return stops.reduce((best, name) => Math.abs(y(name)-projected) < Math.abs(y(best)-projected) ? name : best);
  }
  function focusNode(node) {
    if (!node?.isConnected || node.closest('[inert],[hidden]')) return false;
    node.focus({ preventScroll: true });
    return document.activeElement === node;
  }

  function DenPlacePicker({home, room, homes = [], rooms = [], pages = [], offline, onPlace, onPage, hidden = false}) {
    const [shown,setShown] = useState(false);
    const homeLabel = homes.find(p => p.id === home)?.label || home;
    const roomLabel = rooms.find(p => p.id === room)?.label || (home === 'victoria' ? 'Den' : '');
    const name = [homeLabel,roomLabel].filter(Boolean).join(' ');
    const previousName = useRef(name), [announcement,setAnnouncement] = useState('');
    useEffect(()=>{
      if (previousName.current!==name) { previousName.current=name; setAnnouncement(name); }
    },[name]);
    const preventHeldChoice = e => {
      if (e.repeat && (e.key==='Enter' || e.key===' ')) {e.preventDefault();e.stopPropagation();}
    };
    function group(label, items, selected, select) {
      return <Menu.Group><Menu.GroupLabel className="ds-den-menu-heading">{label}</Menu.GroupLabel>
        <Menu.RadioGroup value={selected} onValueChange={select}>{items.map(item =>
          <Menu.RadioItem value={item.id} key={item.id} closeOnClick className="ds-den-menu-row">
            <span className="ds-den-menu-check"><Menu.RadioItemIndicator><DS.ControlIcon name="check"/></Menu.RadioItemIndicator></span>
            {item.label}</Menu.RadioItem>)}</Menu.RadioGroup></Menu.Group>;
    }
    return <div className="ds-den-place" hidden={hidden}>
      <Menu.Root open={shown && !hidden} onOpenChange={setShown} modal>
        <Menu.Trigger className="ds-den-place-button" aria-label={name} aria-describedby={offline ? 'ds-den-place-offline' : undefined}
          onKeyDownCapture={preventHeldChoice}>
          <span>{homeLabel}</span>{roomLabel && <small>{roomLabel}</small>}
          <DS.ControlIcon name={offline ? 'offline' : 'chevron-down'} small/>
        </Menu.Trigger>
        {offline && <span id="ds-den-place-offline" className="ds-den-sr">Offline</span>}
        <span role="status" className="ds-den-sr">{announcement}</span>
        <Menu.Portal><Menu.Positioner side="bottom" align="start" sideOffset={8} className="ds-den-menu-position">
          <Menu.Popup className="ds-den-menu" aria-label={name} onKeyDownCapture={preventHeldChoice}>
            {group('Homes',homes,home,id=>onPlace?.({home:id}))}
            {rooms.length > 1 && <><Menu.Separator className="ds-den-menu-rule"/>{group('Rooms',rooms,room,id=>onPlace?.({home,room:id}))}</>}
            {pages.length > 0 && <><Menu.Separator className="ds-den-menu-rule"/><Menu.Group aria-label="Pages">{pages.map(item=>
              <Menu.Item key={item.id} className="ds-den-menu-row" disabled={item.disabled} onClick={()=>onPage?.(item.id)}>
                <span className="ds-den-menu-check"/>{item.label}
              </Menu.Item>)}</Menu.Group></>}
          </Menu.Popup>
        </Menu.Positioner></Menu.Portal>
      </Menu.Root>
    </div>;
  }

  function DenTray({ open, onOpenChange, tab = 'controls', onTabChange, page, backLabel = 'Controls', onBack,
    children, chatHostRef, legacyHostRef, cameraHostRef, triggerRef, showTrigger, offline, offlineSince, retrying,
    onRetry, connected, unread, onChatMenu, chatMenuItems, chatMenu, reading, id = 'den-ds-tray', onLayout, chat, detail, onEscapeInner, openedFrom, portalContainer, fixtureHeader, stationDepth, cameraView, onReturnCamera }) {
    const [viewport,setDims] = useState(()=>layout(window.innerWidth,window.innerHeight));
    const shortFixtureSheet = !!fixtureHeader && viewport.sheet && viewport.width<=567 && viewport.height<=540;
    const dims = React.useMemo(()=>{
      if (!shortFixtureSheet) return viewport;
      const half = Math.max(viewport.full,viewport.height-Math.max(304,viewport.height*.60));
      return {...viewport,half};
    },[viewport,shortFixtureSheet]);
    const [detent,setDetent] = useState('half');
    const [dragTop,setDragTop] = useState(null);
    const [keyboard,setKeyboard] = useState(0);
    const [chatFloor,setChatFloor] = useState(214);
    const [edges,setEdges] = useState([false,false]);
    const measure = useRef(null), popup = useRef(null), back = useRef(null);
    const controlsPanel = useRef(null), chatPanel = useRef(null);
    const ownTrigger = useRef(null), returnTo = useRef(null), gesture = useRef(null);
    const lastControl = useRef(null), prior = useRef({open:false,key:null}), stack = useRef([]);
    const skipClick = useRef(false);
    const pageKey = page ? (typeof page === 'string' ? page : [page.kind,page.id,page.fixtureId,page.title,page.subpage].join('/')) : null;
    const isDetail = !!page, isChat = tab === 'chat', sheet = dims.sheet;
    // Root Chat scrolls its transcript and suggestions independently of the fixed composer.
    const panelScrolls = !isChat || isDetail, selectedPanel = isChat ? chatPanel : controlsPanel;
    const layoutCallback = useRef(onLayout);
    layoutCallback.current = onLayout;
    const top = dragTop ?? dims[detent];
    const readingHeight=sheet && keyboard && reading ? 76+192+(popup.current?.querySelector('[data-den-chat-composer]')?.offsetHeight || 68) : 214;
    const floorHeight = sheet && keyboard && isChat && !isDetail ? Math.max(chatFloor,readingHeight) : readingHeight;
    const visibleHeight = Math.max(0, Math.min(dims.height-keyboard, Math.max(floorHeight,dims.height-keyboard-top)));
    const opener = triggerRef || ownTrigger;
    const pageFocus = () => (fixtureHeader && selectedPanel.current?.querySelector('[data-virtual-detail] .ds-vf-families [aria-pressed="true"]')) ||
      popup.current?.querySelector('[role="tab"][aria-selected="true"]');
    const retryButton = useRef(null), retryTab = useRef(null);
    const lastConnection = useRef('online');
    const [connectionMessage,setConnectionMessage] = useState('');
    const connection = retrying ? 'retrying' : offline ? 'offline' : connected ? 'online' : null;
    useEffect(() => {
      if (!connection || lastConnection.current === connection) return;
      lastConnection.current = connection;
      setConnectionMessage(connection === 'retrying' ? 'Reconnecting to Victoria' :
        connection === 'offline' ? 'Can’t reach Victoria' : 'Connected to Victoria');
    }, [connection]);
    const attachRetry = React.useCallback(node => {
      // An automatic recovery can remove a focused retry between key presses.
      if (!node && retryButton.current === document.activeElement) focusNode(pageFocus());
      retryButton.current = node;
    }, []);
    function retryConnection() {
      if (retryButton.current === document.activeElement) {
        retryTab.current = pageFocus();
        focusNode(retryTab.current);
      }
      onRetry?.();
    }
    useLayoutEffect(() => {
      if (retrying) return;
      if (open && offline && retryTab.current && document.activeElement === retryTab.current) focusNode(retryButton.current);
      retryTab.current = null;
    }, [open,offline,retrying]);

    useLayoutEffect(()=>{
      function size() {
        const style = measure.current && getComputedStyle(measure.current);
        const g = layout(window.innerWidth,window.innerHeight,parseFloat(style?.paddingTop)||0,parseFloat(style?.paddingBottom)||0);
        setDims(old=>Object.keys(g).every(k=>g[k] === old[k]) ? old : g);
        const vv = window.visualViewport;
        setKeyboard(vv ? Math.max(0,Math.round(window.innerHeight-vv.height-vv.offsetTop)) : 0);
      }
      size(); window.addEventListener('resize',size);
      window.visualViewport?.addEventListener('resize',size);
      window.visualViewport?.addEventListener('scroll',size);
      return ()=>{
        window.removeEventListener('resize',size);
        window.visualViewport?.removeEventListener('resize',size);
        window.visualViewport?.removeEventListener('scroll',size);
      };
    },[]);
    useLayoutEffect(()=>{
      if (!open || !sheet || !keyboard || !isChat || isDetail) return;
      const host = popup.current?.querySelector('.ds-den-chat-host .den-chat');
      if (!host) return;
      const resize = new ResizeObserver(measureContent);
      const changes = new MutationObserver(measureContent);
      let observedComposer, observedList;
      function measureContent() {
        const composer = host.querySelector('[data-den-chat-composer]');
        const list = composer?.querySelector('.ds-field-popup:not([data-leaving])');
        if (observedComposer !== composer) {
          changes.disconnect();
          changes.observe(host,{childList:true});
          if (composer) changes.observe(composer,{subtree:true,childList:true,attributes:true,attributeFilter:['data-ring','data-leaving']});
        }
        if (observedComposer !== composer || observedList !== list) {
          resize.disconnect();
          if (composer) resize.observe(composer,{box:'border-box'});
          if (list) resize.observe(list,{box:'border-box'});
          observedComposer = composer;
          observedList = list;
        }
        if (!composer) { setChatFloor(214); return; }
        // The normal floor keeps 70px of transcript. The list needs its full height,
        // the sheet edge, and (on keyboard focus) the field ring's extra 4px.
        const listHeight = list ? list.offsetHeight + 1 + (composer.querySelector('[data-ring]') ? 4 : 0) : 0;
        setChatFloor(76 + Math.max(70,listHeight) + composer.offsetHeight);
      }
      measureContent();
      return ()=>{ resize.disconnect(); changes.disconnect(); };
    },[open,sheet,keyboard,isChat,isDetail]);
    useLayoutEffect(()=>{
      if (!open) { setDetent('half'); setDragTop(null); gesture.current=null; }
    },[open]);
    useLayoutEffect(()=>{
      layoutCallback.current?.({...dims, detent, open, keyboard, top: open && sheet ? dims.height-keyboard-visibleHeight : dims.height,
        roomLift: open && sheet ? dims.lift*Math.min(1, Math.max(0,(dims.height-top)/(dims.height-dims.half))) : 0});
    },[dims,detent,open,sheet,top,keyboard,visibleHeight]);
    function selectedFocus() { return focusNode(pageFocus()); }
    useLayoutEffect(()=>{
      const old = prior.current;
      prior.current={open,key:pageKey,stationDepth};
      if (open && !old.open) {
        returnTo.current = document.activeElement?.tagName !== 'BODY' ? document.activeElement : opener.current;
        stack.current=[]; lastControl.current=null;
        if (openedFrom !== 'station' && (!page || returnTo.current === opener.current)) requestAnimationFrame(selectedFocus);
      } else if (open && pageKey !== old.key) {
        const history = stack.current;
        if (openedFrom === 'station' && stationDepth != null && old.stationDepth != null && document.activeElement?.closest('.ds-scan-card')) {
          history.splice(Math.max(0,stationDepth-1));
          if (page.fromClosed) returnTo.current=document.activeElement;
          lastControl.current=null;
          return;
        }
        const previous = history[history.length-1];
        if (previous && pageKey === previous.key) {
          history.pop();
          const byName = previous.name && [...(popup.current?.querySelectorAll('button,a,[role=button]') || [])]
            .find(el => (el.getAttribute('aria-label') || el.textContent?.trim()) === previous.name && el.getClientRects().length);
          if (!focusNode(previous.node) && !focusNode(byName)) selectedFocus();
        } else if (pageKey) {
          const node = lastControl.current;
          history.push({key:old.key,node,name:node?.getAttribute('aria-label') || node?.textContent?.trim()});
          if (openedFrom !== 'station') focusNode(back.current);
        } else { history.length=0; selectedFocus(); }
        lastControl.current=null;
      } else if (!open && old.open) {
        if (!focusNode(returnTo.current) && !focusNode(opener.current)) focusNode(document.querySelector('[aria-label="Den scan"]'));
      }
    },[open,pageKey]);

    function adjust(name) {
      if (name === 'closed') onOpenChange?.(false);
      else setDetent(name);
    }
    function backOrClose(event) {
      if (onEscapeInner?.(event) === true) return;
      if (gesture.current) { gesture.current=null; setDragTop(null); return; }
      if (page && !(fixtureHeader && openedFrom === 'scan')) onBack?.(); else onOpenChange?.(false);
    }
    const action = useRef(backOrClose);
    action.current = !open && cameraView ? onReturnCamera : backOrClose;
    // A browser Back consumes the latest open drawer layer even when the input came from a phone's system navigation.
    const index = useRef(0), pendingTravel = useRef(false);
    useEffect(()=>{
      const pop = () => {
        const value = history.state?.denDrawer?.id === id ? history.state.denDrawer.depth : 0;
        if (pendingTravel.current) { pendingTravel.current=false; index.current=value; return; }
        if (index.current > value) { index.current=value; action.current(); }
      };
      window.addEventListener('popstate',pop);
      return ()=>window.removeEventListener('popstate',pop);
    },[id]);
    useEffect(()=>{
      if (!open && !cameraView && index.current === 0) return;
      const depth = (cameraView?1:0) + (open ? stationDepth ?? (1 + (isDetail && !(fixtureHeader && openedFrom === 'scan') ? Math.max(1,stack.current.length) : 0)) : 0);
      if (depth > index.current) {
        for (let i = index.current+1; i <= depth; i++) history.pushState({...history.state,denDrawer:{id,depth:i}},'');
        index.current=depth;
      } else if (depth < index.current && history.state?.denDrawer?.id === id) {
        pendingTravel.current=true; const distance=depth-index.current; index.current=depth; history.go(distance);
      }
    },[id,open,pageKey,!!fixtureHeader,openedFrom,stationDepth,cameraView]);
    // Home's capture-phase Escape manager defers to Base UI while this non-modal drawer is on top.
    window.HomeOverlay?.useOverlayLayer({key:id+'-escape',active:open,passive:true,initialFocus:'none',onEscape:()=>false});
    const readEdges = React.useCallback(()=>{
      const node = selectedPanel.current;
      if (!node) return;
      const next=[node.scrollTop>1,node.scrollHeight-node.scrollTop-node.clientHeight>1];
      setEdges(old=>next[0]===old[0] && next[1]===old[1] ? old : next);
    },[selectedPanel]);
    useLayoutEffect(()=>{
      const panel=selectedPanel.current;
      if (!open || !panelScrolls || !panel) return;
      readEdges(); const resize = new ResizeObserver(readEdges);
      resize.observe(panel); if (panel.firstElementChild) resize.observe(panel.firstElementChild);
      return ()=>resize.disconnect();
    },[open,panelScrolls,selectedPanel,pageKey,readEdges,children,dims,detent]);

    function startDrag(e) {
      if (!open || gesture.current || e.button!==0 || !e.isPrimary) return;
      const header=e.target.closest('.ds-den-head'), list=e.target.closest('[data-virtual-scroll],[role=tabpanel]');
      if ((!sheet && e.pointerType==='mouse') || (!header && (!list || list.scrollTop>0)) ||
          (!header && e.target.closest('[role=slider],input,textarea,[data-base-ui-swipe-ignore="x"]'))) return;
      gesture.current={id:e.pointerId,x:e.clientX,y:e.clientY,from:detent,base:sheet?dims[detent]:0,
        header:!!header,locked:false,points:[[e.timeStamp,sheet?e.clientY:e.clientX]],capture:e.target};
      if (header) e.target.setPointerCapture(e.pointerId);
    }
    function moveDrag(e) {
      const g=gesture.current; if (!g || g.id!==e.pointerId) return;
      const dx=e.clientX-g.x, dy=e.clientY-g.y, travel=sheet?dy:dx, cross=sheet?dx:dy;
      if (!g.locked) {
        if (Math.max(Math.abs(travel),Math.abs(cross)) < 8) return;
        if (Math.abs(travel) <= Math.abs(cross) || (!g.header && travel < 0) || (!sheet && travel < 0)) {
          gesture.current=null; return;
        }
        g.locked=true; g.capture.setPointerCapture(e.pointerId);
      }
      const raw=g.base+travel;
      const bounded=sheet && raw<dims.full ? dims.full-8*(1-1/(1+.55*(dims.full-raw)/8)) :
        Math.min(sheet ? dims.height : dims.width, Math.max(0,raw));
      g.position=bounded; g.travel=travel;
      g.points.push([e.timeStamp,sheet?e.clientY:e.clientX]); g.points=g.points.filter(p=>e.timeStamp-p[0]<=100);
      setDragTop(bounded);
    }
    function endDrag(e,cancelled=false) {
      const g=gesture.current;
      if (!g || g.id!==e.pointerId) return;
      gesture.current=null;
      if (g.locked) {
        const position=sheet?e.clientY:e.clientX, sample=g.points.find(p=>e.timeStamp-p[0]<=100);
        const velocity=sample && e.timeStamp>sample[0] ? (position-sample[1])/(e.timeStamp-sample[0]) : 0;
        if (sheet) adjust(release(dims,g.from,g.position,g.travel,velocity,cancelled));
        else if (!cancelled && g.travel>=24 && g.travel+velocity*499>dims.width/2) onOpenChange?.(false);
        skipClick.current=true; setTimeout(()=>{skipClick.current=false;},0);
      }
      setDragTop(null);
    }
    function tabPress(value) {
      if (value!==tab || page) onTabChange?.(value);
    }
    const grabKey=e=>{
      const keys={ArrowUp:'full',End:'full',ArrowDown:'half',Home:'half',Enter:detent==='full'?'half':'full',' ':detent==='full'?'half':'full'};
      if (keys[e.key]) { e.preventDefault(); if (!e.repeat) adjust(keys[e.key]); }
    };
    const kind=page?.kind;
    const legacy=kind==='room-tools', camera=kind==='technical' && page.source==='camera';
    const popupStyle={'--den-width':dims.width+'px','--den-height':visibleHeight+'px','--den-keyboard':keyboard+'px',
      '--den-side-drag':(!sheet && dragTop!==null ? dragTop : 0)+'px'};
    return <><i ref={measure} className="ds-den-safe" aria-hidden="true"/>
      <span role="status" aria-atomic="true" data-den-connection-announcement="" className="ds-den-sr">{connectionMessage}</span>
      {showTrigger && <div className="ds-den-controls-corner" data-band={dims.band} inert={open ? '' : undefined}>
        <DS.Button label="Controls" icon="sidebar" kind="secondary" surface="glass" expanded={open} haspopup="dialog"
          aria-controls={id} layout={sheet?'phone':'desktop'} buttonRef={opener} onPress={e=>{
            returnTo.current=e.currentTarget; onTabChange?.('controls'); onOpenChange?.(true);
          }}/></div>}
      <Drawer.Root open={open} modal={false} disablePointerDismissal swipeDirection={sheet?'down':'right'}
        onOpenChange={(next,details)=>{
          if (!next && ['escape-key','close-watcher'].includes(details.reason)) {
            details.cancel(); if (!details.event?.repeat) backOrClose(details.event);
          } else if (next !== open) onOpenChange?.(next);
        }}>
        <Drawer.Portal keepMounted container={portalContainer}><Drawer.Viewport className="ds-den-viewport" data-open={open}>
          <Drawer.Popup ref={popup} id={id} className="ds-den-tray" data-open={open} data-band={dims.band}
            data-dragging={dragTop!==null || undefined} data-detent={detent} style={popupStyle} aria-label="Controls"
            initialFocus={false} finalFocus={false} data-base-ui-swipe-ignore
            onPointerDownCapture={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag}
            onPointerCancel={e=>endDrag(e,true)} onLostPointerCapture={e=>endDrag(e,true)}
            onClickCapture={e=>{if(skipClick.current){e.stopPropagation();e.preventDefault();return;}
              lastControl.current=e.target.closest('button,a,[role=button]');}}>
            <Tabs.Root value={tab} onValueChange={tabPress} className="ds-den-tabs-root">
              {fixtureHeader ? <header className="ds-den-head ds-den-custom-fixture-head" data-den-header>
                {openedFrom !== 'scan' && <DS.Button kind="ghost" icon="chevron-left" iconOnly label="Back to Controls"
                  buttonRef={back} layout={sheet?'phone':'desktop'} onPress={onBack}/>}
                <h2><small>{fixtureHeader.number}</small>{fixtureHeader.name}</h2>
                {sheet && <button type="button" role="slider" aria-label="Sheet height" aria-orientation="vertical"
                  aria-valuemin={1} aria-valuemax={2} aria-valuenow={detent==='full'?2:1}
                  aria-valuetext={detent==='full'?'Full height':'Half height'} onKeyDown={grabKey}
                  onClick={()=>adjust(detent==='full'?'half':'full')}>{detent==='full'?'Reduce':'Expand'}</button>}
                <button type="button" aria-label="Close controls" onClick={()=>onOpenChange?.(false)}>Close</button>
              </header> : <header className="ds-den-head" onClick={e=>{
                if (sheet && e.currentTarget.contains(e.target) && !e.target.closest('button,[role=tab],[role=slider]')) adjust(detent==='half'?'full':'half');
              }}>
                {sheet && <div className="ds-den-grab" role="slider" aria-label="Sheet height" aria-orientation="vertical"
                  aria-valuemin={1} aria-valuemax={2} aria-valuenow={detent==='full'?2:1}
                  aria-valuetext={detent==='full'?'Full height':'Half height'} tabIndex="0" onKeyDown={grabKey}
                  onClick={()=>adjust(detent==='full'?'half':'full')}><span/></div>}
                <div data-den-header className="ds-den-bar"><Tabs.List className="ds-den-tabs ds-segmented" aria-label="Tray" activateOnFocus={false}
                  data-size={sheet?'phone':'desktop'} style={{'--count':2,'--selected':isChat?1:0}}>
                  <span className="ds-segment-pill" aria-hidden="true"/>
                  {['controls','chat'].map(value=><Tabs.Tab key={value} value={value} className="ds-segment-option"
                    aria-label={value==='chat' && unread && (!isChat || isDetail) ? 'Chat, new reply' : undefined}
                    onClick={()=>{if(tab===value && page) tabPress(value);}}>
                    <span className="ds-den-tab-name">{value==='chat'?'Chat':'Controls'}
                      {value==='chat' && unread && (!isChat || isDetail) && <span aria-hidden="true" className="ds-den-unread"/>}</span>
                  </Tabs.Tab>)}
                </Tabs.List>
                <div className="ds-den-head-actions">{isChat && !isDetail && (chatMenu || (chatMenuItems?.length ?
                  <Menu.Root modal>
                    <DS.Button kind="ghost" iconOnly icon="menu" label="Chat menu" haspopup="menu"
                      layout={sheet?'phone':'desktop'} render={<Menu.Trigger/>}/>
                    <Menu.Portal><Menu.Positioner side="bottom" align="end" sideOffset={8} className="ds-den-menu-position">
                      <Menu.Popup className="ds-den-menu" aria-label="Chat menu">
                        {chatMenuItems.map(item=><Menu.Item key={item.id} className="ds-den-menu-row"
                          disabled={item.disabled || !item.onPress} aria-description={item.description}
                          onClick={item.disabled ? undefined : item.onPress}>{item.label}</Menu.Item>)}
                      </Menu.Popup>
                    </Menu.Positioner></Menu.Portal>
                  </Menu.Root> : onChatMenu && <DS.Button kind="ghost" iconOnly icon="menu" label="Chat menu"
                    haspopup="menu" layout={sheet?'phone':'desktop'} onPress={onChatMenu}/>))}
                  <DS.Button kind="ghost" icon="close" iconOnly hang="end" label="Close controls" layout={sheet?'phone':'desktop'}
                    shortcut={isDetail?undefined:'Escape'} onPress={()=>onOpenChange?.(false)}/></div></div>
              </header>}
              {(offline || retrying) && <div className="ds-den-notice" data-retrying={retrying || undefined}><span className="ds-den-notice-text">
                <DS.ControlIcon name={retrying?'busy':'offline'} small/>
                {retrying?'Reconnecting to Victoria…':"Can’t reach Victoria"}{!retrying && offlineSince ? ' since '+offlineSince : ''}</span>
                {onRetry && !retrying && <DS.Button kind="red" size="inline" layout={sheet?'phone':'desktop'} label="Try again"
                  ariaLabel="Try again: reconnect to Victoria" buttonRef={attachRetry} onPress={retryConnection}/>}</div>}
              {isDetail && !fixtureHeader && <div className="ds-den-back"><DS.Button kind="link" chevron="left" label={backLabel}
                ariaLabel={backLabel+', back'} layout={sheet?'phone':'desktop'} buttonRef={back} shortcut="Escape" onPress={onBack}/></div>}
              <div className="ds-den-panel-frame" data-scroll-top={panelScrolls && edges[0]} data-scroll-bottom={panelScrolls && edges[1]}
                onScrollCapture={panelScrolls ? readEdges : undefined}>
                <Tabs.Panel ref={controlsPanel} className="ds-den-panel" value="controls" keepMounted tabIndex={-1}>
                  <div data-den-panel-body>{!isChat && <div data-den-existing-camera ref={cameraHostRef} hidden={!camera}/>}
                    {(!isChat || !isDetail) && children}
                    <div data-den-existing-tools ref={legacyHostRef} hidden={!legacy}/>
                  </div>
                </Tabs.Panel>
                <Tabs.Panel ref={chatPanel} className="ds-den-panel" value="chat" keepMounted tabIndex={-1}>
                  <div data-den-panel-body data-chat-body={!isDetail || undefined}><div className="ds-den-chat-host" ref={chatHostRef} hidden={isDetail}>{chat}</div>
                    {isChat && <div data-den-existing-camera ref={cameraHostRef} hidden={!camera}/>}
                    {isChat && isDetail ? detail || children : null}</div>
                </Tabs.Panel>
              </div>
            </Tabs.Root>
          </Drawer.Popup>
        </Drawer.Viewport></Drawer.Portal>
      </Drawer.Root></>;
  }
  DS.DenTray = DenTray;
  DS.DenPlacePicker = DenPlacePicker;
  DS.DenTray.layout = layout;
  DS.DenTray.release = release;
})();
