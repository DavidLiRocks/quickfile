//! NSWorkspace wake delivery survives sleep without relying on WebView focus.
#[cfg(target_os = "macos")]
pub struct WakeObserver {
    app: tauri::AppHandle,
    center: usize,
    observer: usize,
}
#[cfg(target_os = "macos")]
pub fn observe(
    app: &tauri::AppHandle,
    service: &std::sync::Arc<crate::active_watch::ActiveFileWatchService>,
) -> Result<WakeObserver, String> {
    use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSString};
    let weak = std::sync::Arc::downgrade(service);
    let block = block2::RcBlock::new(move |_: std::ptr::NonNull<NSNotification>| {
        if let Some(service) = weak.upgrade() {
            service.resume_current_native();
        }
    });
    let center: Retained<NSNotificationCenter> = unsafe {
        let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
        if workspace.is_null() {
            return Err("WATCH_UNAVAILABLE".into());
        }
        msg_send![workspace, notificationCenter]
    };
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(&NSString::from_str("NSWorkspaceDidWakeNotification")),
            None,
            None,
            &block,
        )
    };
    Ok(WakeObserver {
        app: app.clone(),
        center: Retained::into_raw(center) as usize,
        observer: Retained::into_raw(observer) as usize,
    })
}
#[cfg(target_os = "macos")]
impl Drop for WakeObserver {
    fn drop(&mut self) {
        let center = self.center;
        let observer = self.observer;
        let _ = self.app.run_on_main_thread(move || unsafe {
            use objc2::{rc::Retained, runtime::ProtocolObject};
            use objc2_foundation::{NSNotificationCenter, NSObjectProtocol};
            if let (Some(center), Some(observer)) = (
                Retained::<NSNotificationCenter>::from_raw(center as *mut _),
                Retained::<ProtocolObject<dyn NSObjectProtocol>>::from_raw(observer as *mut _),
            ) {
                center.removeObserver((*observer).as_ref());
            }
        });
    }
}
