//! Native NSWindow notifications confirm transitions; a queued setter is not confirmation.
use serde::Serialize;
use std::sync::Mutex;
#[derive(Default)]
pub struct FullscreenService {
    pending: Mutex<bool>,
    #[cfg(target_os = "macos")]
    observers: Mutex<Vec<usize>>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FullscreenState {
    pub operation_id: String,
    pub requested: bool,
    pub actual: bool,
    pub confirmed: bool,
}
#[cfg(target_os = "macos")]
mod macos {
    use objc2::{
        msg_send,
        rc::Retained,
        runtime::{AnyObject, ProtocolObject},
    };
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSObjectProtocol, NSString};
    use std::{ptr::NonNull, sync::mpsc, time::Duration};
    use tauri::Manager;
    unsafe fn actual(window: &AnyObject) -> bool {
        let mask: usize = msg_send![window, styleMask];
        mask & (1 << 14) != 0 // NSWindowStyleMaskFullScreen
    }
    pub fn observe(
        window: &tauri::WebviewWindow,
        service: &super::FullscreenService,
    ) -> Result<(), String> {
        let mut observers = service.observers.lock().map_err(|_| "INTERNAL")?;
        if !observers.is_empty() {
            return Ok(());
        }
        let ptr = window.ns_window().map_err(|_| "WINDOW_FAILED")?;
        let object = unsafe { &*ptr.cast::<AnyObject>() };
        let center = NSNotificationCenter::defaultCenter();
        for (name, actual) in [
            ("NSWindowDidEnterFullScreenNotification", true),
            ("NSWindowDidExitFullScreenNotification", false),
        ] {
            use tauri::Emitter;
            let app = window.app_handle().clone();
            let block = block2::RcBlock::new(move |_: NonNull<NSNotification>| {
                let _ = app.emit_to(
                    "main",
                    "quickfile:reader-fullscreen-state",
                    super::FullscreenState {
                        operation_id: String::new(),
                        requested: actual,
                        actual,
                        confirmed: true,
                    },
                );
            });
            let observer = unsafe {
                center.addObserverForName_object_queue_usingBlock(
                    Some(&NSString::from_str(name)),
                    Some(object),
                    None,
                    &block,
                )
            };
            observers.push(Retained::into_raw(observer) as usize);
        }
        Ok(())
    }
    #[cfg(feature = "native-test")]
    pub fn send_escape(window: &tauri::WebviewWindow) -> Result<(), String> {
        let (sender, receiver) = mpsc::sync_channel(1);
        let native = window.clone();
        window.run_on_main_thread(move || {
            let result=(|| -> Result<(),String> {
                use objc2::{class, runtime::Bool};
                let ptr=native.ns_window().map_err(|_| "WINDOW_FAILED")?;
                let object=unsafe { &*ptr.cast::<AnyObject>() };
                let window_number:isize=unsafe {msg_send![object,windowNumber]};
                let characters=NSString::from_str("\u{1b}");
                for kind in [10usize,11usize] {
                    let event:*mut AnyObject=unsafe {msg_send![class!(NSEvent),keyEventWithType:kind, location:objc2_foundation::NSPoint::new(0.0,0.0), modifierFlags:0usize, timestamp:0.0f64, windowNumber:window_number, context:std::ptr::null_mut::<AnyObject>(), characters:&*characters, charactersIgnoringModifiers:&*characters, isARepeat:Bool::NO, keyCode:53u16]};
                    if event.is_null(){return Err("WINDOW_KEY_EVENT_FAILED".into());}
                    unsafe {let _:()=msg_send![object,sendEvent:event];}
                }
                Ok(())
            })();let _=sender.send(result);
        }).map_err(|_| "WINDOW_FAILED")?;
        receiver
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| "WINDOW_QUERY_TIMEOUT")?
    }
    pub fn current(window: &tauri::WebviewWindow) -> Result<bool, String> {
        let (sender, receiver) = mpsc::sync_channel(1);
        let native = window.clone();
        window
            .run_on_main_thread(move || {
                let state = native
                    .ns_window()
                    .map(|ptr| unsafe { actual(&*ptr.cast::<AnyObject>()) })
                    .map_err(|_| "WINDOW_FAILED".to_string());
                let _ = sender.send(state);
            })
            .map_err(|_| "WINDOW_FAILED")?;
        receiver
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| "WINDOW_QUERY_TIMEOUT")?
    }
    struct Subscription {
        app: tauri::AppHandle,
        observers: Vec<usize>,
    }
    impl Drop for Subscription {
        fn drop(&mut self) {
            let observers = std::mem::take(&mut self.observers);
            let _ = self.app.run_on_main_thread(move || {
                let center = NSNotificationCenter::defaultCenter();
                for pointer in observers {
                    unsafe {
                        let observer = Retained::<ProtocolObject<dyn NSObjectProtocol>>::from_raw(
                            pointer as *mut _,
                        )
                        .unwrap();
                        center.removeObserver((*observer).as_ref());
                    }
                }
            });
        }
    }
    pub fn transition(window: &tauri::WebviewWindow, fullscreen: bool) -> Result<bool, String> {
        let (setup_sender, setup_receiver) = mpsc::sync_channel(1);
        let (event_sender, event_receiver) = mpsc::channel();
        let native = window.clone();
        window
            .run_on_main_thread(move || {
                let setup = (|| -> Result<Subscription, String> {
                    let ptr = native.ns_window().map_err(|_| "WINDOW_FAILED")?;
                    let object = unsafe { &*ptr.cast::<AnyObject>() };
                    if unsafe { actual(object) } == fullscreen {
                        let _ = event_sender.send(true);
                        return Ok(Subscription {
                            app: native.app_handle().clone(),
                            observers: Vec::new(),
                        });
                    }
                    #[cfg(feature = "native-test")]
                    {
                        let has_screen: *mut AnyObject = unsafe { msg_send![object, screen] };
                        eprintln!(
                            "[native-test] fullscreen requested={fullscreen} actual={} has_screen={}",
                            unsafe { actual(object) },
                            !has_screen.is_null()
                        );
                    }
                    native.show().map_err(|_| "WINDOW_FAILED")?;
                    native.unminimize().map_err(|_| "WINDOW_FAILED")?;
                    native.set_focus().map_err(|_| "WINDOW_FAILED")?;
                    let center = NSNotificationCenter::defaultCenter();
                    let mut subscription = Subscription {
                        app: native.app_handle().clone(),
                        observers: Vec::new(),
                    };
                    let name = if fullscreen {
                        "NSWindowDidEnterFullScreenNotification"
                    } else {
                        "NSWindowDidExitFullScreenNotification"
                    };
                    let sender = event_sender.clone();
                    let block = block2::RcBlock::new(move |_: NonNull<NSNotification>| {
                        let _ = sender.send(true);
                    });
                    let observer = unsafe {
                        center.addObserverForName_object_queue_usingBlock(
                            Some(&NSString::from_str(name)),
                            Some(object),
                            None,
                            &block,
                        )
                    };
                    subscription
                        .observers
                        .push(Retained::into_raw(observer) as usize);
                    native
                        .set_fullscreen(fullscreen)
                        .map_err(|_| "WINDOW_FAILED")?;
                    Ok(subscription)
                })();
                let _ = setup_sender.send(setup);
            })
            .map_err(|_| "WINDOW_FAILED")?;
        let _subscription = setup_receiver
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| "WINDOW_QUERY_TIMEOUT")??;
        let outcome = event_receiver.recv_timeout(Duration::from_secs(8));
        match outcome {
            Ok(true) => {
                let actual = current(window)?;
                if actual == fullscreen {
                    Ok(actual)
                } else {
                    Err("WINDOW_STATE_MISMATCH".into())
                }
            }
            Ok(false) => Err("WINDOW_NATIVE_TRANSITION_FAILED".into()),
            Err(_) => Err("WINDOW_CONFIRM_TIMEOUT".into()),
        }
    }
}
pub fn current(
    window: &tauri::WebviewWindow,
    operation_id: String,
) -> Result<FullscreenState, String> {
    #[cfg(target_os = "macos")]
    let actual = macos::current(window)?;
    #[cfg(not(target_os = "macos"))]
    let actual = window.is_fullscreen().map_err(|_| "WINDOW_FAILED")?;
    Ok(FullscreenState {
        operation_id,
        requested: actual,
        actual,
        confirmed: true,
    })
}
pub async fn set(
    window: tauri::WebviewWindow,
    service: &FullscreenService,
    operation_id: String,
    fullscreen: bool,
) -> Result<FullscreenState, String> {
    if operation_id.is_empty() || operation_id.len() > 128 {
        return Err("WINDOW_OPERATION_INVALID".into());
    }
    {
        let mut pending = service.pending.lock().map_err(|_| "INTERNAL")?;
        if *pending {
            return Err("WINDOW_BUSY".into());
        }
        *pending = true;
    }
    struct Reset<'a>(&'a Mutex<bool>);
    impl Drop for Reset<'_> {
        fn drop(&mut self) {
            if let Ok(mut pending) = self.0.lock() {
                *pending = false;
            }
        }
    }
    let _reset = Reset(&service.pending);
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let actual = macos::transition(&window, fullscreen)?;
        #[cfg(windows)]
        let actual = {
            window.set_fullscreen(fullscreen).map_err(|_| "WINDOW_FAILED")?;
            let actual = window.is_fullscreen().map_err(|_| "WINDOW_FAILED")?;
            if actual != fullscreen {
                return Err("WINDOW_STATE_MISMATCH".into());
            }
            actual
        };
        #[cfg(not(any(windows, target_os = "macos")))]
        return Err("WINDOW_PLATFORM_UNVERIFIED".into());
        #[cfg(any(windows, target_os = "macos"))]
        {
            let state = FullscreenState {
                operation_id,
                requested: fullscreen,
                actual,
                confirmed: true,
            };
            use tauri::Emitter;
            let _ = window.emit("quickfile:reader-fullscreen-state", &state);
            Ok(state)
        }
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}

pub fn observe(window: &tauri::WebviewWindow, service: &FullscreenService) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    macos::observe(window, service)?;
    #[cfg(not(target_os = "macos"))]
    let _ = (window, service);
    Ok(())
}

#[cfg(all(feature = "native-test", target_os = "macos"))]
pub fn send_test_escape(window: &tauri::WebviewWindow) -> Result<(), String> {
    macos::send_escape(window)
}
