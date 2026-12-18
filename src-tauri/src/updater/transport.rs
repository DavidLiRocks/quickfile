//! Ephemeral NSURLSession transport for macOS updater requests.
//!
//! Uses `ephemeralSessionConfiguration` so system proxy settings (HTTP, HTTPS,
//! SOCKS, PAC, and exception rules) are evaluated dynamically per request in
//! `System` mode, and disabled via an empty `connectionProxyDictionary` in
//! `Direct` mode without touching disk caches or cookies.

use super::Result;
use crate::settings::update_preferences::UpdateConnectionMode;
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{NSObject, NSObjectProtocol, ProtocolObject},
    AnyThread, DefinedClass,
};
use objc2_foundation::{
    NSData, NSDictionary, NSError, NSHTTPURLResponse, NSMutableURLRequest, NSString, NSURLRequest,
    NSURLRequestCachePolicy, NSURLResponse, NSURLSession, NSURLSessionConfiguration,
    NSURLSessionDataDelegate, NSURLSessionDataTask, NSURLSessionDelegate,
    NSURLSessionResponseDisposition, NSURLSessionTask, NSURLSessionTaskDelegate, NSURL,
};
use std::{
    fs::File,
    io::Write,
    sync::Mutex,
    time::Duration,
};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use url::Url;

const MAX_REDIRECTS: usize = 5;
const REQUEST_IDLE_TIMEOUT: f64 = 20.0;
const USER_AGENT: &str = concat!("QuickFile/", env!("CARGO_PKG_VERSION"));
const NS_URL_ERROR_CANCELLED: isize = -999;

pub enum Destination {
    Memory {
        bytes: Vec<u8>,
        limit_error: &'static str,
    },
    File {
        file: File,
        received: u64,
        total: Option<u64>,
        limit_error: &'static str,
        on_progress: Box<dyn FnMut(u64, Option<u64>) + Send>,
    },
    Done,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Output {
    Memory(Vec<u8>),
    File,
}

struct TransferState {
    max_bytes: u64,
    redirects: usize,
    got_ok_response: bool,
    error: Option<&'static str>,
    destination: Destination,
    allow_redirect: Box<dyn Fn(&Url) -> bool + Send + Sync>,
    done_tx: Option<oneshot::Sender<Result<Output>>>,
}

impl TransferState {
    fn limit_error(&self) -> &'static str {
        match &self.destination {
            Destination::Memory { limit_error, .. } => limit_error,
            Destination::File { limit_error, .. } => limit_error,
            Destination::Done => "UPDATE_NETWORK",
        }
    }

    fn fail(&mut self, code: &'static str) {
        if self.error.is_none() {
            self.error = Some(code);
        }
    }
}

struct DelegateIvars {
    state: Mutex<TransferState>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = DelegateIvars]
    struct SessionDelegate;

    unsafe impl NSObjectProtocol for SessionDelegate {}

    unsafe impl NSURLSessionDelegate for SessionDelegate {}

    unsafe impl NSURLSessionTaskDelegate for SessionDelegate {
        #[unsafe(method(URLSession:task:willPerformHTTPRedirection:newRequest:completionHandler:))]
        unsafe fn will_perform_http_redirection(
            &self,
            _session: &NSURLSession,
            task: &NSURLSessionTask,
            _response: &NSHTTPURLResponse,
            request: &NSURLRequest,
            completion_handler: &block2::DynBlock<dyn Fn(*mut NSURLRequest)>,
        ) {
            let allowed = {
                let mut state = self.ivars().state.lock().unwrap();
                let target = request
                    .URL()
                    .and_then(|url| url.absoluteString())
                    .and_then(|text| Url::parse(&text.to_string()).ok());
                let ok = state.error.is_none()
                    && state.redirects < MAX_REDIRECTS
                    && target.as_ref().is_some_and(|url| (state.allow_redirect)(url));
                if ok {
                    state.redirects += 1;
                } else {
                    state.fail("UPDATE_NETWORK");
                }
                ok
            };
            if allowed {
                let ptr: *const NSURLRequest = request;
                completion_handler.call((ptr.cast_mut(),));
            } else {
                completion_handler.call((std::ptr::null_mut(),));
                task.cancel();
            }
        }

        #[unsafe(method(URLSession:task:didCompleteWithError:))]
        fn did_complete_with_error(
            &self,
            _session: &NSURLSession,
            _task: &NSURLSessionTask,
            error: Option<&NSError>,
        ) {
            let (tx, outcome) = {
                let mut state = self.ivars().state.lock().unwrap();
                let tx = state.done_tx.take();
                let destination = std::mem::replace(&mut state.destination, Destination::Done);
                let outcome = if let Some(code) = state.error {
                    Err(code)
                } else if let Some(ns_err) = error {
                    if ns_err.code() == NS_URL_ERROR_CANCELLED {
                        Err("UPDATE_CANCELLED")
                    } else if state.got_ok_response
                        && matches!(destination, Destination::File { .. })
                    {
                        Err("UPDATE_DOWNLOAD_INTERRUPTED")
                    } else {
                        Err("UPDATE_NETWORK")
                    }
                } else if !state.got_ok_response {
                    Err("UPDATE_NETWORK")
                } else {
                    match destination {
                        Destination::Memory { bytes, .. } => Ok(Output::Memory(bytes)),
                        Destination::File {
                            mut file,
                            received,
                            total,
                            ..
                        } => {
                            if received == 0 || total.is_some_and(|expected| expected != received) {
                                Err("UPDATE_DOWNLOAD_INTERRUPTED")
                            } else if file.flush().is_err() {
                                Err("UPDATE_STAGING_FAILED")
                            } else {
                                Ok(Output::File)
                            }
                        }
                        Destination::Done => Err("UPDATE_NETWORK"),
                    }
                };
                (tx, outcome)
            };
            if let Some(tx) = tx {
                let _ = tx.send(outcome);
            }
        }
    }

    unsafe impl NSURLSessionDataDelegate for SessionDelegate {
        #[unsafe(method(URLSession:dataTask:didReceiveResponse:completionHandler:))]
        unsafe fn did_receive_response(
            &self,
            _session: &NSURLSession,
            _data_task: &NSURLSessionDataTask,
            response: &NSURLResponse,
            completion_handler: &block2::DynBlock<dyn Fn(NSURLSessionResponseDisposition)>,
        ) {
            let disposition = {
                let mut state = self.ivars().state.lock().unwrap();
                if state.error.is_some() {
                    NSURLSessionResponseDisposition::Cancel
                } else if let Some(http) = response.downcast_ref::<NSHTTPURLResponse>() {
                    match http.statusCode() {
                        200 => {
                            let expected = response.expectedContentLength();
                            let expected = u64::try_from(expected).ok();
                            if expected.is_some_and(|len| len > state.max_bytes) {
                                let code = state.limit_error();
                                state.fail(code);
                                NSURLSessionResponseDisposition::Cancel
                            } else {
                                if let Destination::File { total, .. } = &mut state.destination {
                                    *total = expected;
                                }
                                state.got_ok_response = true;
                                NSURLSessionResponseDisposition::Allow
                            }
                        }
                        404 => {
                            state.fail("UPDATE_ASSET_MISSING");
                            NSURLSessionResponseDisposition::Cancel
                        }
                        403 | 429 => {
                            state.fail("UPDATE_RATE_LIMIT");
                            NSURLSessionResponseDisposition::Cancel
                        }
                        _ => {
                            state.fail("UPDATE_NETWORK");
                            NSURLSessionResponseDisposition::Cancel
                        }
                    }
                } else {
                    state.fail("UPDATE_NETWORK");
                    NSURLSessionResponseDisposition::Cancel
                }
            };
            completion_handler.call((disposition,));
        }

        #[unsafe(method(URLSession:dataTask:didReceiveData:))]
        fn did_receive_data(
            &self,
            _session: &NSURLSession,
            data_task: &NSURLSessionDataTask,
            data: &NSData,
        ) {
            let chunk = data.to_vec();
            if chunk.is_empty() {
                return;
            }
            let cancel_task = {
                let mut state = self.ivars().state.lock().unwrap();
                if state.error.is_some() {
                    true
                } else {
                    let max_bytes = state.max_bytes;
                    let mut error = None;
                    match &mut state.destination {
                        Destination::Memory { bytes, limit_error } => {
                            if bytes.len() as u64 + chunk.len() as u64 > max_bytes {
                                error = Some(*limit_error);
                            } else {
                                bytes.extend_from_slice(&chunk);
                            }
                        }
                        Destination::File {
                            file,
                            received,
                            total,
                            limit_error,
                            on_progress,
                        } => {
                            let next = *received + chunk.len() as u64;
                            if next > max_bytes {
                                error = Some(*limit_error);
                            } else if file.write_all(&chunk).is_err() {
                                error = Some("UPDATE_STAGING_FAILED");
                            } else {
                                *received = next;
                                on_progress(*received, *total);
                            }
                        }
                        Destination::Done => {
                            error = Some("UPDATE_NETWORK");
                        }
                    }
                    if let Some(code) = error {
                        state.fail(code);
                        true
                    } else {
                        false
                    }
                }
            };
            if cancel_task {
                data_task.cancel();
            }
        }
    }
);

impl SessionDelegate {
    fn new(state: TransferState) -> Retained<Self> {
        let this = Self::alloc().set_ivars(DelegateIvars {
            state: Mutex::new(state),
        });
        unsafe { msg_send![super(this), init] }
    }
}

struct SessionGuard(Retained<NSURLSession>);

impl Drop for SessionGuard {
    fn drop(&mut self) {
        self.0.invalidateAndCancel();
    }
}

fn session_configuration(
    mode: UpdateConnectionMode,
    timeout: Duration,
) -> Retained<NSURLSessionConfiguration> {
    let config = NSURLSessionConfiguration::ephemeralSessionConfiguration();
    config.setURLCache(None);
    config.setHTTPCookieStorage(None);
    config.setTimeoutIntervalForRequest(timeout.as_secs_f64().min(REQUEST_IDLE_TIMEOUT));
    config.setTimeoutIntervalForResource(timeout.as_secs_f64());
    if mode == UpdateConnectionMode::Direct {
        let empty = NSDictionary::new();
        unsafe { config.setConnectionProxyDictionary(Some(&empty)) };
    }
    config
}

pub async fn fetch(
    url: &Url,
    mode: UpdateConnectionMode,
    allow_redirect: Box<dyn Fn(&Url) -> bool + Send + Sync>,
    timeout: Duration,
    max_bytes: u64,
    destination: Destination,
    cancel: &CancellationToken,
) -> Result<Output> {
    if cancel.is_cancelled() {
        return Err("UPDATE_CANCELLED");
    }

    let (done_tx, done_rx) = oneshot::channel();
    let (session, task) = {
        let ns_url = NSURL::URLWithString(&NSString::from_str(url.as_str()))
            .ok_or("UPDATE_NETWORK")?;
        let request = NSMutableURLRequest::requestWithURL_cachePolicy_timeoutInterval(
            &ns_url,
            NSURLRequestCachePolicy::ReloadIgnoringLocalCacheData,
            timeout.as_secs_f64(),
        );
        request.setHTTPMethod(&NSString::from_str("GET"));
        request.setValue_forHTTPHeaderField(
            Some(&NSString::from_str(USER_AGENT)),
            &NSString::from_str("User-Agent"),
        );

        let config = session_configuration(mode, timeout);

        let delegate = SessionDelegate::new(TransferState {
            max_bytes,
            redirects: 0,
            got_ok_response: false,
            error: None,
            destination,
            allow_redirect,
            done_tx: Some(done_tx),
        });
        let proto: &ProtocolObject<dyn NSURLSessionDelegate> = ProtocolObject::from_ref(&*delegate);
        let session = unsafe {
            NSURLSession::sessionWithConfiguration_delegate_delegateQueue(
                &config,
                Some(proto),
                None,
            )
        };
        let task = session.dataTaskWithRequest(&request);
        task.resume();
        (SessionGuard(session), task)
    };

    tokio::select! {
        biased;
        _ = cancel.cancelled() => {
            task.cancel();
            session.0.invalidateAndCancel();
            Err("UPDATE_CANCELLED")
        }
        result = done_rx => {
            session.0.finishTasksAndInvalidate();
            result.unwrap_or(Err("UPDATE_NETWORK"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs::OpenOptions,
        io::{Read, Write},
    };

    #[test]
    fn connection_mode_controls_proxy_dictionary_without_disk_state() {
        let system = session_configuration(UpdateConnectionMode::System, Duration::from_secs(25));
        assert!(system.connectionProxyDictionary().is_none());
        assert!(system.URLCache().is_none());
        assert!(system.HTTPCookieStorage().is_none());

        let direct = session_configuration(UpdateConnectionMode::Direct, Duration::from_secs(25));
        let proxies = direct
            .connectionProxyDictionary()
            .expect("direct mode must set an empty proxy dictionary");
        assert_eq!(proxies.count(), 0);
    }

    #[test]
    fn download_maps_truncated_body_oversize_and_midflight_cancellation() {
        let temp = tempfile::tempdir().unwrap();

        // Truncated Content-Length body -> UPDATE_DOWNLOAD_INTERRUPTED
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url: Url = format!("http://{}/archive.tar.gz", listener.local_addr().unwrap())
            .parse()
            .unwrap();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let _ = socket.read(&mut [0; 1024]).unwrap();
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 100\r\nConnection: close\r\n\r\npartial"
            )
            .unwrap();
            let _ = socket.flush();
            std::thread::sleep(Duration::from_millis(50));
        });
        let file = OpenOptions::new_temp(&temp.path().join("truncated"));
        let result = tauri::async_runtime::block_on(fetch(
            &url,
            UpdateConnectionMode::Direct,
            Box::new(|_| false),
            Duration::from_secs(3),
            1024,
            Destination::File {
                file,
                received: 0,
                total: None,
                limit_error: "UPDATE_ARCHIVE_TOO_LARGE",
                on_progress: Box::new(|_, _| {}),
            },
            &CancellationToken::new(),
        ));
        assert_eq!(result, Err("UPDATE_DOWNLOAD_INTERRUPTED"));
        server.join().unwrap();

        // Chunked body exceeding max_bytes -> UPDATE_ARCHIVE_TOO_LARGE
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url: Url = format!("http://{}/oversize.tar.gz", listener.local_addr().unwrap())
            .parse()
            .unwrap();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let _ = socket.read(&mut [0; 1024]).unwrap();
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n10\r\n0123456789abcdef\r\n0\r\n\r\n"
            )
            .unwrap();
        });
        let file = OpenOptions::new_temp(&temp.path().join("oversize"));
        let result = tauri::async_runtime::block_on(fetch(
            &url,
            UpdateConnectionMode::Direct,
            Box::new(|_| false),
            Duration::from_secs(3),
            8,
            Destination::File {
                file,
                received: 0,
                total: None,
                limit_error: "UPDATE_ARCHIVE_TOO_LARGE",
                on_progress: Box::new(|_, _| {}),
            },
            &CancellationToken::new(),
        ));
        assert!(matches!(result, Err("UPDATE_ARCHIVE_TOO_LARGE")));
        server.join().unwrap();

        // Mid-flight cancel -> UPDATE_CANCELLED
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url: Url = format!("http://{}/cancel.tar.gz", listener.local_addr().unwrap())
            .parse()
            .unwrap();
        let cancel = CancellationToken::new();
        let trigger = cancel.clone();
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let _ = socket.read(&mut [0; 1024]).unwrap();
            let _ = write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 1000\r\nConnection: close\r\n\r\nhello"
            );
            let _ = socket.flush();
            let _ = done_rx.recv_timeout(Duration::from_secs(3));
        });
        let file = OpenOptions::new_temp(&temp.path().join("cancel"));
        let result = tauri::async_runtime::block_on(fetch(
            &url,
            UpdateConnectionMode::Direct,
            Box::new(|_| false),
            Duration::from_secs(3),
            1024,
            Destination::File {
                file,
                received: 0,
                total: None,
                limit_error: "UPDATE_ARCHIVE_TOO_LARGE",
                on_progress: Box::new(move |_, _| trigger.cancel()),
            },
            &cancel,
        ));
        let _ = done_tx.send(());
        assert_eq!(result, Err("UPDATE_CANCELLED"));
        server.join().unwrap();
    }

    trait TempFileExt {
        fn new_temp(path: &std::path::Path) -> File;
    }
    impl TempFileExt for std::fs::OpenOptions {
        fn new_temp(path: &std::path::Path) -> File {
            Self::new()
                .write(true)
                .create_new(true)
                .open(path)
                .unwrap()
        }
    }
}
