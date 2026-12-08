import type {CreateFileAssociationsPanel,SettingsDialog,SettingsDialogOptions,SettingsSection} from '../settings/dialog';
import type {UpdatePreferences} from '../settings/update-preferences';
import type {RecentFoldersClient} from '../settings/recent-folders-panel';

interface LazySettingsDialogOptions extends Omit<SettingsDialogOptions, 'updatePreferences' | 'recentFoldersClient'> {
  loadUpdatePreferences?: () => Promise<UpdatePreferences>;
  loadFileAssociationsPanel?: () => Promise<CreateFileAssociationsPanel>;
  loadRecentFoldersClient?: () => Promise<RecentFoldersClient>;
}
/** Settings is needed on explicit invocation only. Its UI keeps sole ownership
 * of focus/locale/fullscreen behavior once mounted; startup constructs no modal. */
export class LazySettingsDialog {
  private dialog?:SettingsDialog;
  private loading?:Promise<void>;
  private epoch=0;
  private disposed=false;
  private preferences?: UpdatePreferences;
  constructor(private readonly options:LazySettingsDialogOptions){}
  get isOpen():boolean{return !!this.loading||!!this.dialog?.isOpen;}
  get updatePreferences(): UpdatePreferences | undefined { return this.preferences; }
  open(section?: SettingsSection):Promise<void>{
    if(this.disposed)return Promise.resolve();if(this.loading)return this.loading;
    const epoch=++this.epoch;
    const task=(async()=>{
      if (!this.dialog) {
        const [{SettingsDialog}, preferences, associations, recentFoldersClient] = await Promise.all([
          import('../settings/dialog'),
          this.options.loadUpdatePreferences?.(),
          this.options.createFileAssociationsPanel ?? this.options.loadFileAssociationsPanel?.(),
          this.options.loadRecentFoldersClient?.(),
        ]);
        if (this.disposed || epoch !== this.epoch) return;
        this.dialog = new SettingsDialog({
          ...this.options, updatePreferences: preferences, createFileAssociationsPanel: associations, recentFoldersClient,
        });
        this.preferences = preferences;
      }
      await this.dialog.open(section);
    })().finally(()=>{if(this.loading===task)this.loading=undefined;});
    this.loading=task;return task;
  }
  consumeCommand(command:string):boolean{
    if(this.loading){if(command==='close')this.close();return ['close','undo','redo','save','pin'].includes(command);}
    return this.dialog?.consumeCommand(command)??false;
  }
  close():void{this.epoch++;this.loading=undefined;this.dialog?.close();}
  dispose():void{this.disposed=true;this.close();this.dialog?.dispose();}
}
