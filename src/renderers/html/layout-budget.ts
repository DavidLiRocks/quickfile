import type { DefaultTreeAdapterTypes as P } from 'parse5';
import { htmlFailure } from './model';

export const HTML_LAYOUT_LIMITS = Object.freeze({inlineUnits:65_536, unbrokenInlineUnits:8_192});
const boundaries = new Set('body p div section article main li pre blockquote table tr td th caption figure figcaption dd dt header footer h1 h2 h3 h4 h5 h6 br hr textarea'.split(' '));
const ignored = new Set(['head','style','script','title']);

/** Worker-only check after active content removal. Inline spans cannot reset
 * shaping work. HTML pre is bounded too: author CSS can make it wrap. */
export function assertHtmlLayout(root:P.Node, signal:AbortSignal):void {
  let units=0, unbroken=0;
  const reset=()=>{units=0;unbroken=0;};
  const stack:Array<{node:P.Node;exit?:boolean}>=[{node:root}];
  while(stack.length){
    signal.throwIfAborted();
    const {node,exit}=stack.pop()!;
    const tag='tagName' in node ? node.tagName : '';
    if(ignored.has(tag))continue;
    if(exit){if(boundaries.has(tag))reset();continue;}
    if(boundaries.has(tag))reset();
    // A soft break ends only the word-shaping run. It does not start a new
    // inline region, so repeated wbr cannot bypass the total flow budget.
    if(tag==='wbr')unbroken=0;
    if(node.nodeName==='#text'){
      const value=(node as P.TextNode).value;
      units+=value.length;
      if(units>HTML_LAYOUT_LIMITS.inlineUnits)htmlFailure('HTML_LAYOUT_LIMIT');
      for(let i=0;i<value.length;i++){
        unbroken=/[\s\u200b\-/]/.test(value[i]!) ? 0 : unbroken+1;
        if(unbroken>HTML_LAYOUT_LIMITS.unbrokenInlineUnits)htmlFailure('HTML_LAYOUT_LIMIT');
      }
    }
    if('childNodes' in node){
      stack.push({node,exit:true});
      for(let i=node.childNodes.length-1;i>=0;i--)stack.push({node:node.childNodes[i]!});
    }
  }
}
