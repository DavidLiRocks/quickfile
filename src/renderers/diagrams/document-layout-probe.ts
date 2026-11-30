// M0 layout experiment only. The product Markdown adapter is owned by M2.
export async function probeDocumentLayout(container:HTMLElement):Promise<Record<string,unknown>> {
  const root=document.createElement('section');root.style.cssText='display:grid;grid-template-columns:1fr 1fr;gap:12px';
  const source=document.createElement('pre'),preview=document.createElement('div');
  for(const pane of [source,preview]) pane.style.cssText='height:320px;overflow:auto;margin:0;line-height:20px;white-space:pre';
  root.append(source,preview); container.append(root);
  const lines=Array.from({length:50000},(_,i)=>`Line ${i+1}: ${'x'.repeat(80)}`);
  let text=lines.join('\n');text+='x'.repeat(5*1024*1024-new TextEncoder().encode(text).length-' END_OF_SOURCE'.length)+' END_OF_SOURCE';
  const started=performance.now(); let imageUrl='';
  try {
    source.textContent=text;
    for(let batch=0;batch<1000;batch+=50) {
      const fragment=document.createDocumentFragment();
      for(let i=batch;i<batch+50;i++){const block=document.createElement('p');block.textContent=`Block ${i+1}: ${'content '.repeat(6)}`;block.dataset.line=String(i*50);fragment.append(block);}
      preview.append(fragment);await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    }
    const anchor=preview.children[500] as HTMLElement;
    preview.scrollTop=anchor.offsetTop-preview.offsetTop;
    source.scrollTop=25000*20;
    const before=anchor.getBoundingClientRect().top-preview.getBoundingClientRect().top;
    const image=new Image();image.alt='Delayed local layout image';
    (preview.children[100] as HTMLElement).append(image);
    imageUrl=URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="teal"/></svg>'],{type:'image/svg+xml'}));
    image.src=imageUrl;await image.decode();await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    const displaced=anchor.getBoundingClientRect().top-preview.getBoundingClientRect().top;
    // Preserve the measured block anchor after asynchronous image layout.
    preview.scrollTop+=displaced-before;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    const restored=anchor.getBoundingClientRect().top-preview.getBoundingClientRect().top;
    source.scrollTop=source.scrollHeight;
    return {sourceBytes:new TextEncoder().encode(source.textContent!).length,sourceLines:source.textContent!.split('\n').length,sourceComplete:source.textContent===text,sourceEnd:source.textContent!.endsWith('END_OF_SOURCE'),horizontalOverflow:source.scrollWidth>source.clientWidth,verticalOverflow:source.scrollHeight>source.clientHeight,nodeCount:root.querySelectorAll('*').length,anchorErrorPx:Math.abs(restored-before),imageWidth:image.naturalWidth,imageHeight:image.naturalHeight,elapsedMs:performance.now()-started,scope:'DOM/source preservation/reflow experiment; not the M2 Markdown synchronization implementation'};
  } finally {if(imageUrl)URL.revokeObjectURL(imageUrl);root.remove();}
}
