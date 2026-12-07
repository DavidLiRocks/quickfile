use super::*;
use objc2::{
    class, msg_send,
    rc::{autoreleasepool, Retained},
    runtime::AnyObject,
};
use objc2_foundation::NSString;
use std::{
    ffi::c_void,
    ptr,
    sync::{mpsc, Arc},
};
use tauri::{Emitter, Manager};

type Object = Retained<AnyObject>;
type CF = *const c_void;
const VIEWER: u32 = 2;
const EDITOR: u32 = 4;
const ALL: u32 = u32::MAX;
const EVENT: &str = "quickfile:file-associations-changed";

#[link(name = "AppKit", kind = "framework")]
extern "C" {}
#[link(name = "UniformTypeIdentifiers", kind = "framework")]
extern "C" {}
#[link(name = "CoreServices", kind = "framework")]
extern "C" {
    fn LSCopyDefaultRoleHandlerForContentType(content_type: CF, roles: u32) -> CF;
    fn LSCopyDefaultApplicationURLForContentType(
        content_type: CF,
        roles: u32,
        error: *mut CF,
    ) -> CF;
}

fn strings(values: Option<Object>) -> impl Iterator<Item = String> {
    let count: usize = values
        .as_ref()
        .map_or(0, |values| unsafe { msg_send![&**values, count] });
    (0..count).filter_map(move |index| {
        let value: Option<Retained<NSString>> =
            unsafe { msg_send![&**values.as_ref()?, objectAtIndex: index] };
        value.map(|value| value.to_string())
    })
}

fn type_with_id(id: &str) -> Option<Object> {
    let id = NSString::from_str(id);
    unsafe { msg_send![class!(UTType), typeWithIdentifier: &*id] }
}

fn workspace() -> Object {
    unsafe { msg_send![class!(NSWorkspace), sharedWorkspace] }
}

fn file_url(path: &str) -> Object {
    let path = NSString::from_str(path);
    unsafe { msg_send![class!(NSURL), fileURLWithPath: &*path] }
}

fn app_at(url: &AnyObject) -> Option<App> {
    let path: Option<Retained<NSString>> = unsafe { msg_send![url, path] };
    let path = Path::new(&path?.to_string())
        .canonicalize()
        .ok()?
        .into_os_string()
        .into_string()
        .ok()?;
    let canonical = file_url(&path);
    let bundle: Option<Object> = unsafe { msg_send![class!(NSBundle), bundleWithURL: &*canonical] };
    let bundle = bundle?;
    let bundle_id: Option<Retained<NSString>> = unsafe { msg_send![&*bundle, bundleIdentifier] };
    let bundle_id = bundle_id?.to_string();
    let file_manager: Object = unsafe { msg_send![class!(NSFileManager), defaultManager] };
    let path_string = NSString::from_str(&path);
    let name: Retained<NSString> =
        unsafe { msg_send![&*file_manager, displayNameAtPath: &*path_string] };
    Some(App {
        identity: Identity { bundle_id, path },
        name: name.to_string(),
    })
}

fn role(id: &NSString, mask: u32) -> (Option<App>, Option<String>) {
    let cf = (id as *const NSString).cast();
    // Copy APIs transfer ownership. The returned CF objects are toll-free
    // bridged to NSURL/NSString, including for release through Retained.
    let url = unsafe {
        Retained::from_raw(
            LSCopyDefaultApplicationURLForContentType(cf, mask, ptr::null_mut())
                .cast_mut()
                .cast::<AnyObject>(),
        )
    };
    let bundle_id = unsafe {
        Retained::from_raw(
            LSCopyDefaultRoleHandlerForContentType(cf, mask)
                .cast_mut()
                .cast::<NSString>(),
        )
    };
    (
        url.and_then(|url| app_at(&url)),
        bundle_id.map(|id| id.to_string()),
    )
}

fn agrees(finder: Option<&App>, role: &(Option<App>, Option<String>)) -> bool {
    match (finder, &role.0, &role.1) {
        (None, None, None) => true,
        (Some(finder), Some(app), Some(id)) => {
            finder.identity == app.identity && finder.identity.bundle_id == *id
        }
        _ => false,
    }
}

struct Mac;
impl Platform for Mac {
    fn resolve(&self, extension: &str) -> Option<ResolvedType> {
        let extension = NSString::from_str(extension);
        let ty: Option<Object> =
            unsafe { msg_send![class!(UTType), typeWithFilenameExtension: &*extension] };
        let ty = ty?;
        let id: Retained<NSString> = unsafe { msg_send![&*ty, identifier] };
        let name: Option<Retained<NSString>> = unsafe { msg_send![&*ty, localizedDescription] };
        let dynamic: bool = unsafe { msg_send![&*ty, isDynamic] };
        let declared: bool = unsafe { msg_send![&*ty, isDeclared] };
        let text = type_with_id("public.text")
            .is_some_and(|text| unsafe { msg_send![&*ty, conformsToType: &*text] });
        let tags: Object = unsafe { msg_send![&*ty, tags] };
        let key = NSString::from_str("public.filename-extension");
        let extensions = strings(unsafe { msg_send![&*tags, objectForKey: &*key] })
            .map(|value| value.to_ascii_lowercase())
            .collect();
        Some(ResolvedType {
            name: name.map_or_else(|| id.to_string(), |name| name.to_string()),
            id: id.to_string(),
            extensions,
            stable: declared && !dynamic,
            text,
        })
    }

    fn current(&self, content_type: &str) -> Readback {
        let Some(ty) = type_with_id(content_type) else {
            return Readback::default();
        };
        let url: Option<Object> =
            unsafe { msg_send![&*workspace(), URLForApplicationToOpenContentType: &*ty] };
        let finder = url.as_ref().and_then(|url| app_at(url));
        let id = NSString::from_str(content_type);
        let disagrees =
            (url.is_some() && finder.is_none()) || !agrees(finder.as_ref(), &role(&id, ALL));
        // Finder uses the combined default. Individual viewer and editor
        // overrides can legitimately differ and are surfaced as such.
        let roles_differ = [VIEWER, EDITOR]
            .into_iter()
            .any(|mask| !agrees(finder.as_ref(), &role(&id, mask)));
        Readback {
            finder,
            disagrees,
            roles_differ,
        }
    }

    fn candidates(&self, content_type: &str) -> Vec<App> {
        let Some(ty) = type_with_id(content_type) else {
            return Vec::new();
        };
        let urls: Object =
            unsafe { msg_send![&*workspace(), URLsForApplicationsToOpenContentType: &*ty] };
        let count: usize = unsafe { msg_send![&*urls, count] };
        let mut seen = BTreeSet::new();
        (0..count)
            .filter_map(|index| {
                let url: Object = unsafe { msg_send![&*urls, objectAtIndex: index] };
                app_at(&url)
            })
            .filter(|app| seen.insert(app.identity.clone()))
            .collect()
    }

    fn claims(&self, app: &Identity, row: &TypeRow) -> bool {
        let url = file_url(&app.path);
        let bundle: Option<Object> = unsafe { msg_send![class!(NSBundle), bundleWithURL: &*url] };
        let Some(bundle) = bundle else { return false };
        let key = NSString::from_str("CFBundleDocumentTypes");
        let declarations: Option<Object> =
            unsafe { msg_send![&*bundle, objectForInfoDictionaryKey: &*key] };
        let Some(declarations) = declarations else {
            return false;
        };
        if !unsafe { msg_send![&*declarations, isKindOfClass: class!(NSArray)] } {
            return false;
        }
        let count: usize = unsafe { msg_send![&*declarations, count] };
        let role = NSString::from_str("CFBundleTypeRole");
        let content_types = NSString::from_str("LSItemContentTypes");
        let extensions = NSString::from_str("CFBundleTypeExtensions");
        (0..count).any(|index| {
            let declaration: Object = unsafe { msg_send![&*declarations, objectAtIndex: index] };
            if !unsafe { msg_send![&*declaration, isKindOfClass: class!(NSDictionary)] } {
                return false;
            }
            let role: Option<Retained<NSString>> =
                unsafe { msg_send![&*declaration, objectForKey: &*role] };
            if !role.is_some_and(|value| matches!(value.to_string().as_str(), "Editor" | "Viewer"))
            {
                return false;
            }
            let types: Option<Object> =
                unsafe { msg_send![&*declaration, objectForKey: &*content_types] };
            if types.is_some() {
                return strings(types).any(|value| row.content_type.as_ref() == Some(&value));
            }
            strings(unsafe { msg_send![&*declaration, objectForKey: &*extensions] })
                .any(|value| row.extensions.contains(&value.to_ascii_lowercase()))
        })
    }
}

// Only the installed formal release may issue writes. Debug and isolated
// webdriver bundles can read real type metadata to diagnose the catalog.
fn installed(app: &tauri::AppHandle) -> Option<Identity> {
    if cfg!(any(debug_assertions, test, feature = "native-test"))
        || app.config().identifier != IDENTIFIER
    {
        return None;
    }
    let bundle: Object = unsafe { msg_send![class!(NSBundle), mainBundle] };
    let url: Object = unsafe { msg_send![&*bundle, bundleURL] };
    let identity = app_at(&url)?.identity;
    let home = app.path().home_dir().ok()?;
    let path = Path::new(&identity.path);
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    (identity.bundle_id == IDENTIFIER
        && [
            PathBuf::from("/Applications/QuickFile.app"),
            home.join("Applications/QuickFile.app"),
        ]
        .iter()
        .any(|approved| approved == path)
        && exe == path.join("Contents/MacOS/quickfile"))
    .then_some(identity)
}

// The final AppKit dispatch either consumes the permit once or observes it
// closed. Timeout and native issue are linearized even if preparation stalls.
#[derive(Default)]
struct IssueState {
    closed: bool,
    issued: bool,
}
#[derive(Default)]
struct IssuePermit(Mutex<IssueState>);
impl IssuePermit {
    fn issue(&self, deadline: Instant, invoke: impl FnOnce()) -> bool {
        let Ok(mut state) = self.0.lock() else {
            return false;
        };
        if state.closed || state.issued || Instant::now() >= deadline {
            return false;
        }
        state.issued = true;
        invoke();
        true
    }

    fn close(&self) -> bool {
        let Ok(mut state) = self.0.lock() else {
            return false;
        };
        state.closed = true;
        state.issued
    }
}

fn callback_outcome(error: *mut AnyObject) -> Completion {
    let Some(error) = (unsafe { error.as_ref() }) else {
        return Completion::Unconfirmed;
    };
    let code: isize = unsafe { msg_send![error, code] };
    let domain: Retained<NSString> = unsafe { msg_send![error, domain] };
    match (domain.to_string().as_str(), code) {
        ("NSCocoaErrorDomain", 3072) | ("NSOSStatusErrorDomain", -128 | -60006) => {
            Completion::Cancelled
        }
        ("NSCocoaErrorDomain", 257 | 513)
        | ("NSOSStatusErrorDomain", -54 | -10826 | -60005)
        | ("NSPOSIXErrorDomain", 1 | 13) => Completion::Denied,
        _ => Completion::Failed,
    }
}

fn notify(app: &tauri::AppHandle) {
    let _ = app.emit_to("main", EVENT, ());
}

// A completed request must get a chance to save its outcome even if the
// Settings tab closed during consent. Later catalogs also retry dirty writes.
fn retry_history(app: &tauri::AppHandle) {
    let service = app.state::<FileAssociations>();
    let started = service.state.lock().is_ok_and(|mut state| {
        if !state.history_dirty || state.history_retry_scheduled {
            return false;
        }
        state.history_retry_scheduled = true;
        true
    });
    if !started {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        for (delay, last) in [(150, false), (500, false), (2_000, true)] {
            std::thread::sleep(Duration::from_millis(delay));
            let service = app.state::<FileAssociations>();
            let Ok(mut state) = service.state.lock() else {
                return;
            };
            state.compact_history(&service.root);
            if !state.history_dirty || last {
                state.history_retry_scheduled = false;
                drop(state);
                notify(&app);
                return;
            }
        }
    });
}

fn finish(app: &tauri::AppHandle, change: &Change, outcome: Completion) {
    let service = app.state::<FileAssociations>();
    if let Ok(mut state) = service.state.lock() {
        state.finish(&service.root, change, outcome);
    }
    retry_history(app);
    notify(app);
}

fn schedule(app: tauri::AppHandle, change: Change) {
    let deadline = Instant::now() + TIMEOUT;
    // Do the durable dispatch fence on this worker before posting to AppKit.
    let service = app.state::<FileAssociations>();
    let marked = service
        .state
        .lock()
        .is_ok_and(|mut state| state.mark_may_have_issued(&service.root, &change).is_ok());
    if !marked {
        finish(&app, &change, Completion::NotSent);
        return;
    }
    let permit = Arc::new(IssuePermit::default());
    let (complete, wait) = mpsc::channel::<()>();
    let main_permit = Arc::clone(&permit);
    let main_app = app.clone();
    let main_change = change.clone();
    let dispatch = app.run_on_main_thread(move || {
        if Instant::now() >= deadline {
            return;
        }
        if !main_change.still_current(&Mac)
            || installed(&main_app).is_none_or(|installed| {
                main_change.target.identity.bundle_id == IDENTIFIER
                    && (main_change.target.identity != installed || !Mac.claims(&installed, &main_change.row))
            })
        {
            // An unissued request may still lose to the deadline, so all
            // completion paths verify its operation ID before settling the row.
            main_permit.close();
            let _ = complete.send(());
            let app = main_app.clone();
            tauri::async_runtime::spawn_blocking(move || finish(&app, &main_change, Completion::Changed));
            return;
        }
        let Some(ty) = type_with_id(&main_change.row.id) else { return };
        let url = file_url(&main_change.target.identity.path);
        let callback = block2::RcBlock::new(move |error: *mut AnyObject| {
            let _ = complete.send(());
            let app = main_app.clone();
            let change = main_change.clone();
            let outcome = callback_outcome(error);
            tauri::async_runtime::spawn_blocking(move || {
                finish(&app, &change, outcome);
                if outcome == Completion::Unconfirmed {
                    confirm_readback(&app, &change);
                }
            });
        });
        let workspace = workspace();
        main_permit.issue(deadline, || unsafe {
            let _: () = msg_send![&*workspace, setDefaultApplicationAtURL: &*url, toOpenContentType: &*ty, completionHandler: &*callback];
        });
    });
    if dispatch.is_err() {
        finish(&app, &change, Completion::NotSent);
        return;
    }
    tauri::async_runtime::spawn_blocking(move || {
        if wait
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .is_ok()
        {
            return;
        }
        if !permit.close() {
            finish(&app, &change, Completion::NotSent);
            return;
        }
        let service = app.state::<FileAssociations>();
        if let Ok(mut state) = service.state.lock() {
            if state.has_active(&change) {
                state.record(&change.row.id, change.report(Status::Pending), None);
            }
        }
        notify(&app);
    });
}

fn confirm_readback(app: &tauri::AppHandle, change: &Change) {
    for delay in [0, 75, 150, 300, 600] {
        std::thread::sleep(Duration::from_millis(delay));
        let matched =
            autoreleasepool(|_| Mac.current(&change.row.id).matches(&change.target.identity));
        if matched {
            let service = app.state::<FileAssociations>();
            if let Ok(mut state) = service.state.lock() {
                state.confirm_readback(&service.root, change);
            }
            retry_history(app);
            notify(app);
            return;
        }
    }
    // A candidate can disappear during this readback window.
    notify(app);
}

fn main_only(window: &tauri::WebviewWindow) -> Result<()> {
    (window.label() == "main")
        .then_some(())
        .ok_or("OPERATION_FORBIDDEN")
}

#[tauri::command]
pub async fn list_file_associations(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<Catalog> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        autoreleasepool(|_| {
            app.state::<FileAssociations>()
                .catalog(&Mac, installed(&app).as_ref())
        })
    })
    .await
    .map_err(|_| "ASSOCIATION_UNAVAILABLE")?
}

#[tauri::command]
pub async fn list_association_handlers(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    row_id: String,
    catalog_revision: String,
) -> Result<Vec<AppOption>> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        autoreleasepool(|_| {
            app.state::<FileAssociations>().handlers(
                &Mac,
                installed(&app).as_ref(),
                &row_id,
                &catalog_revision,
            )
        })
    })
    .await
    .map_err(|_| "ASSOCIATION_UNAVAILABLE")?
}

#[tauri::command]
pub async fn set_file_association(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    request: SetRequest,
) -> Result<Report> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        autoreleasepool(|_| {
            match app
                .state::<FileAssociations>()
                .begin(&Mac, installed(&app).as_ref(), request)?
            {
                Ok(change) => {
                    let report = change.report(Status::Waiting);
                    schedule(app, change);
                    Ok(report)
                }
                Err(report) => Ok(report),
            }
        })
    })
    .await
    .map_err(|_| "ASSOCIATION_UNAVAILABLE")?
}

#[tauri::command]
pub async fn bind_local_html_file(window: tauri::WebviewWindow, app: tauri::AppHandle) -> Result<bool> {
    main_only(&window)?;
    let installation = autoreleasepool(|_| installed(&app)).ok_or("INSTALLED_RELEASE_REQUIRED")?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .add_filter("HTML", &["html", "htm"])
        .set_parent(&window)
        .pick_file()
        .await
    else {
        return Ok(false);
    };
    let path = file.path().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let is_html = |path: &Path| {
            path.extension()
                .and_then(|value| value.to_str())
                .is_some_and(|value| value.eq_ignore_ascii_case("html") || value.eq_ignore_ascii_case("htm"))
        };
        let canonical = path.canonicalize().map_err(|_| "ASSOCIATION_FILE_UNAVAILABLE")?;
        if !is_html(&path) || !is_html(&canonical) || !canonical.is_file() {
            return Err("ASSOCIATION_FILE_UNAVAILABLE");
        }
        let path = canonical.into_os_string().into_string().map_err(|_| "ASSOCIATION_FILE_UNAVAILABLE")?;
        let (complete, wait) = mpsc::channel();
        let request_path = path.clone();
        let request_app = app.clone();
        let target = installation.clone();
        app.run_on_main_thread(move || {
            if installed(&request_app).as_ref() != Some(&target) {
                let _ = complete.send(Completion::Changed);
                return;
            }
            let app_url = file_url(&target.path);
            let document = file_url(&request_path);
            let callback = block2::RcBlock::new(move |error: *mut AnyObject| {
                let _ = complete.send(callback_outcome(error));
            });
            // AppKit limits this selector to the chosen file. Its type-wide
            // setters treat HTML as part of the default web browser choice.
            unsafe {
                let _: () = msg_send![&*workspace(), setDefaultApplicationAtURL: &*app_url, toOpenFileAtURL: &*document, completionHandler: &*callback];
            }
        })
        .map_err(|_| "ASSOCIATION_UNAVAILABLE")?;
        match wait.recv_timeout(TIMEOUT) {
            Ok(Completion::Unconfirmed) => {}
            Ok(Completion::Cancelled) => return Ok(false),
            _ => return Err("ASSOCIATION_UNAVAILABLE"),
        }
        for delay in [0, 75, 150, 300, 600] {
            std::thread::sleep(Duration::from_millis(delay));
            let matches = autoreleasepool(|_| {
                let document = file_url(&path);
                let url: Option<Object> = unsafe { msg_send![&*workspace(), URLForApplicationToOpenURL: &*document] };
                url.and_then(|url| app_at(&url)).is_some_and(|app| app.identity == installation)
            });
            if matches {
                return Ok(true);
            }
        }
        Err("ASSOCIATION_UNAVAILABLE")
    })
    .await
    .map_err(|_| "ASSOCIATION_UNAVAILABLE")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_issue_cannot_send_a_request() {
        let permit = IssuePermit::default();
        assert!(!permit.issue(Instant::now(), || panic!("expired request issued")));
        assert!(!permit.close());
        assert!(!permit.issue(Instant::now() + TIMEOUT, || panic!("closed request issued")));
    }

    #[test]
    fn issue_permit_records_a_single_native_invocation() {
        let permit = IssuePermit::default();
        let deadline = Instant::now() + TIMEOUT;
        assert!(permit.issue(deadline, || {}));
        assert!(!permit.issue(deadline, || panic!("request issued twice")));
        assert!(permit.close());
    }

    #[test]
    #[ignore = "read-only Launch Services probe for a local macOS GUI session"]
    fn probe_current_types() {
        autoreleasepool(|_| {
            for row in type_rows(&Mac) {
                let Some(id) = row.content_type.as_deref() else {
                    println!(
                        "files={:?} restriction={:?}",
                        row.filenames, row.restriction
                    );
                    continue;
                };
                let readback = Mac.current(id);
                let candidates = Mac.candidates(id);
                println!("extensions={:?} type={id} tags={:?} restriction={:?} handlerPresent={} finderAgreement={} rolesAgree={} candidates={} quickFileClaims={}",
                    row.extensions, row.system_extensions, row.restriction, readback.finder.is_some(),
                    !readback.disagrees, !readback.roles_differ, candidates.len(),
                    candidates.iter().filter(|app| app.identity.bundle_id == IDENTIFIER && Mac.claims(&app.identity, &row)).count());
            }
        });
    }
}
