//! Print only the rendered report. The temporary WebView has no Tauri bridge,
//! scheme handlers, script permission, network resources or persistent storage.
use crate::{broker::Broker, html_preview::HtmlPreviews};
use dispatch2::{run_on_main, MainThreadBound};
use objc2::{
    define_class, msg_send, rc::Retained, runtime::ProtocolObject, sel, DefinedClass,
    MainThreadOnly,
};
use objc2_app_kit::{NSPrintInfo, NSPrintOperation, NSPrintingPaginationMode, NSWindow};
use objc2_foundation::{
    MainThreadMarker, NSError, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString,
};
use objc2_web_kit::{
    WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKWebView,
    WKWebViewConfiguration, WKWebsiteDataStore,
};
use std::{
    cell::Cell,
    sync::{mpsc, Mutex},
    time::Duration,
};
use tauri::Manager;

const MAX_PRINT_BYTES: usize = 20 * 1024 * 1024;
const POLICY: &str = concat!(
    "<!doctype html><meta charset=utf-8><meta http-equiv=\"Content-Security-Policy\" content=\"",
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; ",
    "base-uri 'none'; form-action 'none'\">"
);
static PRINTING: Mutex<()> = Mutex::new(());

struct PrintJob {
    initial: Cell<bool>,
    result: mpsc::Sender<bool>,
    finished: mpsc::Sender<()>,
}

define_class!(
    // SAFETY: This NSObject subclass implements the WebKit delegate signatures
    // on the main thread. The print job retains the delegate alongside the view.
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = PrintJob]
    struct HtmlPrintDelegate;
    impl HtmlPrintDelegate {
        #[unsafe(method(printOperationDidRun:success:contextInfo:))]
        fn completed(&self, _: &NSPrintOperation, _: bool, _: *mut std::ffi::c_void) {
            // Closing or canceling the system panel both end this job.
            let _ = self.ivars().finished.send(());
        }
    }
    unsafe impl NSObjectProtocol for HtmlPrintDelegate {}
    unsafe impl WKNavigationDelegate for HtmlPrintDelegate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide(
            &self,
            _: &WKWebView,
            action: &WKNavigationAction,
            reply: &block2::DynBlock<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            // loadHTMLString with no base URL is the only permitted navigation.
            let initial = self.ivars().initial.replace(false)
                && unsafe { action.request() }
                    .URL()
                    .and_then(|url| url.absoluteString())
                    .is_some_and(|url| url.to_string() == "about:blank");
            reply.call((if initial {
                WKNavigationActionPolicy::Allow
            } else {
                WKNavigationActionPolicy::Cancel
            },));
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn loaded(&self, _: &WKWebView, _: Option<&WKNavigation>) {
            let _ = self.ivars().result.send(true);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed_early(&self, _: &WKWebView, _: Option<&WKNavigation>, _: &NSError) {
            let _ = self.ivars().result.send(false);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn failed(&self, _: &WKWebView, _: Option<&WKNavigation>, _: &NSError) {
            let _ = self.ivars().result.send(false);
        }
    }
);

type PrintPage = MainThreadBound<(Retained<WKWebView>, Retained<HtmlPrintDelegate>)>;

fn load(
    mtm: MainThreadMarker,
    document: &str,
    result: mpsc::Sender<bool>,
    finished: mpsc::Sender<()>,
) -> Result<PrintPage, String> {
    let this = HtmlPrintDelegate::alloc(mtm).set_ivars(PrintJob {
        initial: Cell::new(true),
        result,
        finished,
    });
    // SAFETY: All WebKit objects are initialized and used only on the main thread.
    unsafe {
        let delegate: Retained<HtmlPrintDelegate> = msg_send![super(this), init];
        let config = WKWebViewConfiguration::new(mtm);
        config.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));
        config
            .defaultWebpagePreferences()
            .setAllowsContentJavaScript(false);
        let frame = NSRect::new(NSPoint::new(0., 0.), NSSize::new(1024., 768.));
        let view = WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), frame, &config);
        view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        view.loadHTMLString_baseURL(&NSString::from_str(document), None)
            .ok_or("PRINT_FAILED")?;
        Ok(MainThreadBound::new((view, delegate), mtm))
    }
}

#[tauri::command]
pub async fn print_html_preview(
    app: tauri::AppHandle,
    preview_id: String,
    html: String,
) -> Result<(), String> {
    if html.is_empty() || html.len() > MAX_PRINT_BYTES {
        return Err("RESOURCE_BUDGET".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PRINTING.try_lock().map_err(|_| "PRINT_BUSY")?;
        let validate = || {
            app.state::<HtmlPreviews>()
                .validate_print(&app.state::<Broker>(), &preview_id)
        };
        validate()?;
        let (sender, receiver) = mpsc::channel();
        let (finished, closed) = mpsc::channel();
        let document = format!("{POLICY}{html}");
        let page = run_on_main(|mtm| load(mtm, &document, sender, finished))?;
        if receiver.recv_timeout(Duration::from_secs(15)) != Ok(true) {
            return Err("PRINT_FAILED".into());
        }
        // The user may have switched documents while WebKit was laying out.
        run_on_main(|mtm| -> Result<(), String> {
            validate()?;
            if NSPrintOperation::currentOperation(mtm).is_some() {
                return Err("PRINT_BUSY".into());
            }
            let main = app.get_webview_window("main").ok_or("PRINT_FAILED")?;
            let ptr = main.ns_window().map_err(|_| "PRINT_FAILED")?;
            // SAFETY: The main window is owned by Tauri. Access it on the main thread.
            let window = unsafe { ptr.cast::<NSWindow>().as_ref() }.ok_or("PRINT_FAILED")?;
            if !window.isKeyWindow() || window.attachedSheet().is_some() {
                return Err("PRINT_BUSY".into());
            }
            let (view, delegate) = page.get(mtm);
            let info = NSPrintInfo::new();
            info.setHorizontalPagination(NSPrintingPaginationMode::Fit);
            info.setVerticallyCentered(false);
            // SAFETY: The loaded view lives through the modal operation on the main thread.
            let operation = unsafe { view.printOperationWithPrintInfo(&info) };
            operation.setShowsPrintPanel(true);
            // WebKit computes the page range asynchronously. A synchronous run
            // can emit blank pages before the first layout reply arrives.
            operation.setCanSpawnSeparateThread(true);
            // SAFETY: Keep both the view and its delegate alive until this exact
            // AppKit completion selector fires, including when the user cancels.
            unsafe {
                operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                    window,
                    Some(delegate),
                    Some(sel!(printOperationDidRun:success:contextInfo:)),
                    std::ptr::null_mut(),
                );
            }
            Ok(())
        })?;
        closed.recv().map_err(|_| "PRINT_FAILED".to_string())
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}
