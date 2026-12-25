import type {CreateFileAssociationsPanel,SettingsDialog,SettingsDialogOptions,SettingsSection} from '../settings/dialog';
import type {UpdatePreferences} from '../settings/update-preferences';
import type {SharePreferences} from '../settings/share-preferences';
import type {RecentFoldersClient} from '../settings/recent-folders-panel';
import type { SettingsWindowHost } from '../settings/window-host';

interface LazySettingsDialogOptions extends Omit<SettingsDialogOptions, 'updatePreferences' | 'recentFoldersClient' | 'sharePreferences'> {
  nativeWindow?: boolean;
  loadUpdatePreferences?: () => Promise<UpdatePreferences>;
  loadSharePreferences?: () => Promise<SharePreferences>;
  loadFileAssociationsPanel?: () => Promise<CreateFileAssociationsPanel>;
  loadRecentFoldersClient?: () => Promise<RecentFoldersClient>;
}
/** Native windows never block the reader. Only the browser fallback is modal. */
export class LazySettingsDialog {
  private native?: SettingsWindowHost;
  private dialog?:SettingsDialog;
  private loading?:Promise<void>;
  private epoch=0;
  private disposed=false;
  private preferences?: UpdatePreferences;
  private share?: SharePreferences;
  constructor(private readonly options:LazySettingsDialogOptions){}
  get isOpen():boolean{return !this.options.nativeWindow && (!!this.loading || !!this.dialog?.isOpen);}
  get updatePreferences(): UpdatePreferences | undefined { return this.preferences; }
  get sharePreferences(): SharePreferences | undefined { return this.share; }
  open(section?: SettingsSection):Promise<void>{
    if(this.disposed)return Promise.resolve();if(this.loading)return this.loading;
    const epoch=++this.epoch;
    const task=(async()=>{
      if (this.options.nativeWindow) {
        if (!this.native) {
          const [{ SettingsWindowHost }, update, share] = await Promise.all([
            import('../settings/window-host'), this.options.loadUpdatePreferences?.(), this.options.loadSharePreferences?.(),
          ]);
          if (this.disposed || epoch !== this.epoch) return;
          const host = await SettingsWindowHost.create(this.options.settings, this.options.i18n, update, share);
          if (this.disposed || epoch !== this.epoch) { host.dispose(); return; }
          this.preferences = update;
          this.share = share;
          this.native = host;
        }
        return this.native.open(section);
      }
      if (!this.dialog) {
        const [{SettingsDialog}, preferences, associations, recentFoldersClient, sharePreferences] = await Promise.all([
          import('../settings/dialog'),
          this.options.loadUpdatePreferences?.(),
          this.options.createFileAssociationsPanel ?? this.options.loadFileAssociationsPanel?.(),
          this.options.loadRecentFoldersClient?.(),
          this.options.loadSharePreferences?.(),
        ]);
        if (this.disposed || epoch !== this.epoch) return;
        this.dialog = new SettingsDialog({
          ...this.options, updatePreferences: preferences, createFileAssociationsPanel: associations, recentFoldersClient, sharePreferences,
        });
        this.preferences = preferences;
        this.share = sharePreferences;
      }
      await this.dialog.open(section);
    })().finally(()=>{if(this.loading===task)this.loading=undefined;});
    this.loading=task;return task;
  }
  consumeCommand(command:string):boolean{
    if (this.options.nativeWindow) return false;
    if(this.loading){if(command==='close')this.close();return ['close','undo','redo','save','pin'].includes(command);}
    return this.dialog?.consumeCommand(command)??false;
  }
  close():void{this.epoch++;this.loading=undefined;this.dialog?.close();this.native?.close();}
  dispose():void{this.disposed=true;this.close();this.dialog?.dispose();this.native?.dispose();}
}
