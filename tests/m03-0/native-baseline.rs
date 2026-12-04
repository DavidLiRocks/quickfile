//! Reproduces acknowledged 0.2 limitations. Passing here means reproduced, not fixed.
use crate::broker::Broker;
use std::{
    fs::{File, FileTimes},
    path::PathBuf,
};
use uuid::Uuid;
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!("quickfile-m03-baseline-{}", Uuid::new_v4()));
        std::fs::create_dir(&p).unwrap();
        Self(p)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
#[test]
fn baseline_pdf_range_accepts_new_bytes_when_size_and_mtime_are_restored() {
    let root = Temp::new();
    let path = root.0.join("sample.pdf");
    // A broker-only PDF byte fixture: no renderer is invoked in this baseline probe.
    let before = b"%PDF-1.7\nAAAABBBB\n%%EOF\n";
    let after = b"%PDF-1.7\nCCCCDDDD\n%%EOF\n";
    std::fs::write(&path, before).unwrap();
    let modified = path.metadata().unwrap().modified().unwrap();
    let broker = Broker::default();
    let doc = broker.register_document(&path).unwrap();
    let lease = broker.begin(&doc.id, 1).unwrap();
    let first = broker.read(&lease.read_token, 9, 4).unwrap();
    std::fs::write(&path, after).unwrap();
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(FileTimes::new().set_modified(modified))
        .unwrap();
    let second = broker.read(&lease.read_token, 13, 4).unwrap();
    assert_eq!([first, second].concat(), b"AAAADDDD");
    broker.end(&lease.read_token);
    println!("BASELINE LIMITATION: PDF range lease mixed old/new bytes; T03-025/028 must replace this behavior with immutable snapshot reads");
}
#[test]
fn baseline_transfer_success_then_same_request_retry_returns_base_expired() {
    let root = Temp::new();
    let path = root.0.join("sample.md");
    std::fs::write(&path, b"old edit baseline").unwrap();
    let broker = Broker::default();
    let old = broker.register_document(&path).unwrap();
    let lease = broker
        .begin_text_read(&old.id, &old.registration_id, 1)
        .unwrap();
    broker
        .retain_text_baseline(&old.id, &old.registration_id, &lease.base_version)
        .unwrap();
    broker.end(&lease.read_token);
    let next = broker.register_document(&path).unwrap();
    assert_ne!(old.registration_id, next.registration_id);
    broker
        .transfer_text_baseline(
            &old.id,
            &old.registration_id,
            &next.registration_id,
            &lease.base_version,
        )
        .unwrap();
    assert_eq!(
        broker
            .transfer_text_baseline(
                &old.id,
                &old.registration_id,
                &next.registration_id,
                &lease.base_version
            )
            .unwrap_err(),
        "BASE_EXPIRED"
    );
    println!("BASELINE LIMITATION: transfer retry cannot recover lost ACK; T03-025/027 must add operation receipts/query without advancing edit bytes");
}
