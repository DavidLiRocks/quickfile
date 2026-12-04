import type {PreviewFindPanel} from '../search/panel';
import type {PreviewSearchTarget} from '../search/contracts';
import type {I18nService} from '../i18n/service';
/** Search UI is needed on Find, not while displaying the first document. */
export class LazyPreviewFindPanel {
  private panel?:PreviewFindPanel;
  private epoch=0;
  private disposed=false;
  constructor(private readonly parent:HTMLElement,private readonly i18n:I18nService,private readonly failed:(cause:unknown)=>void){}
  open(target:PreviewSearchTarget):void{
    const epoch=++this.epoch,focus=document.activeElement as HTMLElement|null;
    void import('../search/panel').then(({PreviewFindPanel})=>{
      if(this.disposed||epoch!==this.epoch)return;
      this.panel??=new PreviewFindPanel(this.parent,{i18n:this.i18n});this.panel.open(target,focus);
    }).catch(cause=>{if(!this.disposed&&epoch===this.epoch)this.failed(cause);});
  }
  close(restore=true):void{this.epoch++;this.panel?.close(restore);}
  dispose():void{this.disposed=true;this.epoch++;this.panel?.dispose();}
}
