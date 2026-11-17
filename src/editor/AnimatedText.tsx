import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useDelayRender } from 'remotion';
import { motionProgress, textAtFrame, textGraphemes, type CompositionElement } from './document';

type Piece = { text: string; x: number; y: number; width: number; unit: number; offset: number };
type Layout = { key: string; pieces: Piece[]; count: number };

/** Measure the original shaped text outside transformed parents; only its presentation is split. */
export function AnimatedText({ element, frame, width, height, fontSize, letterSpacing }: {
  element: CompositionElement; frame: number; width: number; height: number; fontSize: number; letterSpacing: number;
}) {
  const text = textAtFrame(element, frame), a = element.textAnimation!;
  const root = useRef<HTMLSpanElement>(null), [layout, setLayout] = useState<Layout>();
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const key = JSON.stringify([text,width,height,fontSize,letterSpacing,element.textAppearance,a.unit]);
  useLayoutEffect(() => {
    if (!root.current || a.mode === 'counter') return;
    let cancelled = false;
    const handle = delayRender('Measure animated typography'), host = document.createElement('div');
    const styles = getComputedStyle(root.current), source = document.createElement('span');
    const appearance=element.textAppearance, fontFamily=appearance?.fontFamily??'sans-serif', fontWeight=String(appearance?.fontWeight??400), fontStyle=appearance?.italic?'italic':'normal';
    Object.assign(host.style, {
      position:'fixed', left:'-100000px', top:'0', visibility:'hidden', width:width+'px', height:height+'px',
      display:'flex', alignItems:'center', justifyContent:styles.justifyContent || (appearance?.textAlign==='left'?'flex-start':appearance?.textAlign==='right'?'flex-end':'center'),
      fontFamily, fontSize:fontSize+'px', fontWeight, fontStyle,
      lineHeight:String(appearance?.lineHeight??1.2), letterSpacing:letterSpacing+'px', textAlign:appearance?.textAlign??'center', whiteSpace:'pre-wrap',
    });
    source.style.cssText = 'display:block;max-width:100%;min-width:0'; source.textContent = text; host.append(source);
    host.setAttribute('aria-hidden','true'); document.body.append(host);
    const measure = async () => {
      await document.fonts.load(`${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`, text || 'M');
      await document.fonts.ready;
      if (cancelled) return;
      const node = source.firstChild, pieces: Piece[] = [];
      if (!node) { flushSync(() => setLayout({key,pieces,count:0})); return; }
      const calibration = document.createElement('span'); calibration.textContent = 'M'; calibration.style.position='absolute'; host.append(calibration);
      const range = document.createRange(); range.selectNodeContents(calibration);
      const insetY = range.getBoundingClientRect().top - calibration.getBoundingClientRect().top;
      const origin = host.getBoundingClientRect();
      const words = [...new Intl.Segmenter(undefined,{granularity:'word'}).segment(text)];
      let word = 0, unit = -1, lastKey = '', lastLine = -Infinity;
      for (const [index, part] of textGraphemes(text).entries()) {
        range.setStart(node,part.index); range.setEnd(node,part.index+part.text.length);
        const rect = range.getBoundingClientRect();
        if (!part.text.trim() || !rect.width) continue;
        while (word + 1 < words.length && words[word+1].index <= part.index) word++;
        const lineChanged = Math.abs(rect.top-lastLine) > 0.5;
        const group = a.unit === 'character' ? String(index) : a.unit === 'word' ? String(word) : String(Math.round(rect.top*10));
        if (group !== lastKey) { unit++; lastKey=group; }
        const previous = pieces.at(-1);
        if (previous && previous.unit === unit && !lineChanged) {
          previous.text = text.slice(previous.offset,part.index+part.text.length); previous.width=rect.right-origin.left-previous.x;
        } else {
          const piece: Piece = {text:part.text,x:rect.left-origin.left,y:rect.top-origin.top-insetY,width:rect.width,unit,offset:part.index};
          pieces.push(piece);
        }
        lastLine=rect.top;
      }
      // Rendering may capture immediately after continueRender: commit the measured pieces first.
      flushSync(() => setLayout({key,pieces,count:unit+1}));
    };
    void measure().catch(error => { if (!cancelled) cancelRender(error); }).finally(() => { host.remove(); continueRender(handle); });
    return () => { cancelled=true; host.remove(); continueRender(handle); };
  }, [key,a.mode,delayRender,continueRender,cancelRender]);
  if (a.mode === 'counter') return <>{text}</>;
  const current = layout?.key === key ? layout : undefined;
  const elapsed = frame-a.start, finished = current && elapsed >= a.duration+(a.mode==='stagger' ? Math.max(0,current.count-1)*a.stagger : 0);
  const typed = current ? Math.floor(Math.max(0,Math.min(1,elapsed/a.duration))*current.count) : 0;
  return <span ref={root} data-text-ready={!!current} data-text-frame={frame} aria-label={text}
    style={{position:'relative',width:'100%',height:'100%',display:'flex',alignItems:'center',justifyContent:'inherit'}}>
    <span aria-hidden style={{display:'block',maxWidth:'100%',minWidth:0,opacity:finished?1:0}}>{text}</span>
    {!finished && current?.pieces.map((piece,index) => {
      const time=(elapsed-piece.unit*a.stagger)/a.duration, progress=time<=0?0:time>=1?1:motionProgress(time,a.curve,a.easing), remaining=1-progress;
      return <span key={index} aria-hidden data-text-unit={piece.unit} style={{
        position:'absolute',left:piece.x,top:piece.y,width:piece.width,whiteSpace:'pre',
        opacity:a.mode==='typewriter' ? Number(piece.unit<typed) : Math.max(0,Math.min(1,a.fromOpacity+(1-a.fromOpacity)*progress)),
        transform:a.mode==='stagger' ? `translate(${a.fromX*remaining}px, ${a.fromY*remaining}px) rotate(${a.fromRotation*remaining}deg) scale(${a.fromScale+(1-a.fromScale)*progress})` : undefined,
        transformOrigin:'50% 50%',pointerEvents:'none',
      }}>{piece.text}</span>;
    })}
  </span>;
}
