import type {DocumentDialogs,LeaveDialogRequest,ConflictDecision} from '../ui/document-dialogs';
import type {LeaveDecision} from './leave-coordinator';
import type {MessageRef} from '../i18n/app';
/** Human decision surfaces load only when a leave/conflict decision is needed.
 * Pending starts synchronously, so close barriers still see the same decision. */
export class LazyDocumentDialogs {
  private dialog?:DocumentDialogs;
  private loading?:Promise<DocumentDialogs>;
  private disposed=false;
  private epoch=0;
  private outstanding=0;
  private settlement:Promise<void>=Promise.resolve();
  get pending():boolean{return this.outstanding>0||!!this.dialog?.pending;}
  whenSettled():Promise<void>{return this.settlement;}
  private decide<T extends string>(invoke:(dialog:DocumentDialogs)=>Promise<T|'cancel'>):Promise<T|'cancel'>{
    if(this.disposed)return Promise.resolve('cancel');
    this.close();const epoch=this.epoch;this.outstanding++;
    const operation=(async()=>{
      this.loading??=import('../ui/document-dialogs').then(({DocumentDialogs})=>this.dialog??=new DocumentDialogs()).catch(cause=>{this.loading=undefined;throw cause;});
      const dialog=await this.loading;
      if(this.disposed||epoch!==this.epoch)return 'cancel' as const;
      return invoke(dialog);
    })().finally(()=>{this.outstanding--;});
    this.settlement=operation.then(()=>{},()=>{});return operation;
  }
  leave(request:LeaveDialogRequest):Promise<LeaveDecision>{return this.decide(dialog=>dialog.leave(request));}
  conflict(request:{readonly documentId:string;readonly displayName?:string}):Promise<ConflictDecision>{return this.decide(dialog=>dialog.conflict(request));}
  enableHtmlScripts(name: string): Promise<'enable' | 'cancel'> { return this.decide(dialog => dialog.enableHtmlScripts(name)); }
  unresolved(request:{readonly displayName?:string;readonly message?:string|MessageRef}={}):Promise<'cancel'>{return this.decide(dialog=>dialog.unresolved(request));}
  close():void{this.epoch++;this.dialog?.close();}
  dispose():void{this.disposed=true;this.close();this.dialog?.dispose();}
}
