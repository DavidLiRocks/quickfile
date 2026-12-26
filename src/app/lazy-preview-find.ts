import type {PreviewFindPanel} from '../search/panel';
import type {PreviewSearchTarget} from '../search/contracts';
import type {FindSession} from '../search/find-session';
import type {I18nService} from '../i18n/service';
/** Search UI is needed on Find, not while displaying the first document. */
export class LazyPreviewFindPanel {
  private panel?:PreviewFindPanel;
  private epoch=0;
  private pending?: AbortController;
  private disposed=false;
  constructor(private readonly parent:HTMLElement,private readonly i18n:I18nService,private readonly failed:(cause:unknown)=>void){}
  open(target:PreviewSearchTarget,session?:FindSession):void{
    const epoch=++this.epoch,focus=document.activeElement as HTMLElement|null;
    this.pending?.abort();
    const pending = this.pending = new AbortController();
    this.parent.ownerDocument?.addEventListener('pointerdown', () => this.close(false), { capture: true, signal: pending.signal });
    void import('../search/panel').then(({PreviewFindPanel})=>{
      if(this.disposed||epoch!==this.epoch)return;
      this.panel??=new PreviewFindPanel(this.parent,{i18n:this.i18n});this.panel.open(target,focus,session);
    }).catch(cause=>{if(!this.disposed&&epoch===this.epoch)this.failed(cause);})
      .finally(() => { pending.abort(); if (this.pending === pending) this.pending = undefined; });
  }
  close(restore=true):void{this.epoch++;this.pending?.abort();this.panel?.close(restore);}
  dispose():void{this.disposed=true;this.epoch++;this.pending?.abort();this.panel?.dispose();}
}
