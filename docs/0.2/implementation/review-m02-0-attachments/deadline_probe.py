#!/usr/bin/env python3
"""Independent review probe. Writes compiler outputs only to a temporary folder.

Extracts the reviewed receive_before function verbatim except for substituting
its Instant path with a scripted clock. The real Rust mpsc receiver is retained.
Runs the source file's tests with the real clock as a separate verification.
"""

from pathlib import Path
import hashlib
import os
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[4]
SOURCE = ROOT / "src-tauri/src/window_geometry.rs"
RUSTC = Path(os.environ.get("REVIEW_RUSTC", "/Users/newmac/.cargo/bin/rustc"))
BASELINE = "3923d70^"

HARNESS = r'''
mod review_clock {
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::time::Duration;

    thread_local! {
        static TICKS: RefCell<VecDeque<u64>> = RefCell::new(VecDeque::new());
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
    pub struct Instant(pub u64);

    impl Instant {
        pub fn now() -> Self {
            Self(TICKS.with(|ticks| ticks.borrow_mut().pop_front()
                .expect("unexpected clock observation")))
        }

        pub fn checked_duration_since(self, earlier: Self) -> Option<Duration> {
            self.0.checked_sub(earlier.0).map(Duration::from_nanos)
        }
    }

    pub fn set(ticks: &[u64]) {
        TICKS.with(|queue| *queue.borrow_mut() = ticks.iter().copied().collect());
    }
}

/* RECEIVE_BEFORE */

#[cfg(test)]
mod tests {
    use super::*;
    use review_clock::{set, Instant};
    use std::sync::mpsc::{sync_channel, RecvTimeoutError, TrySendError};

    #[test]
    fn queued_at_equal_deadline_is_rejected_and_receiver_is_released() {
        let (sender, receiver) = sync_channel(1);
        sender.send(42).unwrap();
        set(&[10, 10]);
        assert_eq!(receive_before(receiver, Instant(10)), Err(RecvTimeoutError::Timeout));
        assert!(matches!(sender.try_send(43), Err(TrySendError::Disconnected(43))));
    }

    #[test]
    fn queued_after_deadline_is_rejected() {
        let (sender, receiver) = sync_channel(1);
        sender.send(42).unwrap();
        set(&[11, 11]);
        assert_eq!(receive_before(receiver, Instant(10)), Err(RecvTimeoutError::Timeout));
    }

    #[test]
    fn queued_before_deadline_is_returned() {
        let (sender, receiver) = sync_channel(1);
        sender.send(42).unwrap();
        set(&[8, 9]);
        assert_eq!(receive_before(receiver, Instant(10)), Ok(42));
    }

    #[test]
    fn successful_receive_at_equal_deadline_is_rejected() {
        let (sender, receiver) = sync_channel(1);
        sender.send(42).unwrap();
        set(&[9, 10]);
        assert_eq!(receive_before(receiver, Instant(10)), Err(RecvTimeoutError::Timeout));
    }

    #[test]
    fn successful_receive_after_deadline_is_rejected() {
        let (sender, receiver) = sync_channel(1);
        sender.send(42).unwrap();
        set(&[9, 11]);
        assert_eq!(receive_before(receiver, Instant(10)), Err(RecvTimeoutError::Timeout));
    }

    #[test]
    fn disconnected_empty_channel_before_deadline_keeps_error() {
        let (sender, receiver) = sync_channel::<u8>(1);
        drop(sender);
        set(&[0]);
        assert_eq!(receive_before(receiver, Instant(1_000_000)), Err(RecvTimeoutError::Disconnected));
    }

    #[test]
    fn queued_value_before_deadline_survives_sender_disconnect() {
        let (sender, receiver) = sync_channel(1);
        sender.send(42).unwrap();
        drop(sender);
        set(&[0, 1]);
        assert_eq!(receive_before(receiver, Instant(1_000_000)), Ok(42));
    }

    #[test]
    fn empty_live_channel_times_out_and_late_sender_is_rejected() {
        let (sender, receiver) = sync_channel::<u8>(1);
        set(&[0]);
        assert_eq!(receive_before(receiver, Instant(1_000_000)), Err(RecvTimeoutError::Timeout));
        assert!(matches!(sender.try_send(42), Err(TrySendError::Disconnected(42))));
    }
}
'''


def function(source):
    start = source.index("pub fn receive_before")
    end = source.index("\n#[derive", start)
    return source[start:end].replace("std::time::Instant", "crate::review_clock::Instant")


def run(args, expected=0):
    result = subprocess.run([str(arg) for arg in args], cwd=ROOT, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    print(result.stdout, end="", flush=True)
    if result.returncode != expected:
        raise SystemExit(f"Unexpected exit {result.returncode}; expected {expected}")


current_bytes = SOURCE.read_bytes()
print(f"reviewed source sha256: {hashlib.sha256(current_bytes).hexdigest()}", flush=True)
run([RUSTC, "--version"])
old_source = subprocess.check_output(
    ["git", "show", f"{BASELINE}:src-tauri/src/window_geometry.rs"], cwd=ROOT, text=True)

with tempfile.TemporaryDirectory(prefix="fast-file-review-m02-0-") as scratch:
    scratch = Path(scratch)
    real_tests = scratch / "real-clock-tests"
    run([RUSTC, "--edition=2021", "--test", SOURCE, "-o", real_tests])
    print("Current source; real clock:", flush=True)
    run([real_tests, "--test-threads=1"])

    for name, source, expected in [("current", current_bytes.decode(), 0),
                                    ("before-fix", old_source, 101)]:
        path = scratch / f"{name}.rs"
        path.write_text(HARNESS.replace("/* RECEIVE_BEFORE */", function(source)))
        binary = scratch / name
        run([RUSTC, "--edition=2021", "--test", path, "-o", binary])
        print(f"{name}; scripted clock (pre-fix failures are expected):", flush=True)
        run([binary, "--test-threads=1"], expected=expected)

if SOURCE.read_bytes() != current_bytes:
    raise SystemExit("Source changed during review; rerun against a stable file")
print("Review probe completed; production source unchanged.", flush=True)
