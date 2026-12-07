use std::{
    io::{self, BufRead, BufReader, Write},
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};

#[cfg(test)]
static ACTIVE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
#[cfg(test)]
static PEAK: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

#[cfg(test)]
pub(super) fn process_counts() -> (usize, usize) {
    (ACTIVE.load(Ordering::SeqCst), PEAK.load(Ordering::SeqCst))
}

pub(super) struct Process(Child);
impl Process {
    pub fn spawn(terms: &[String], quiet: bool) -> io::Result<(Self, ChildStdin)> {
        let mut command = Command::new("/usr/bin/grep");
        command.env_clear().env("LC_ALL", "en_US.UTF-8").args([
            "-a",
            if quiet { "-q" } else { "-n" },
            "-F",
            "-i",
        ]);
        for term in terms {
            command.args(["-e", term]);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(if quiet { Stdio::null() } else { Stdio::piped() })
            .stderr(Stdio::null())
            .spawn()?;
        let input = child.stdin.take().expect("piped grep stdin");
        #[cfg(test)]
        PEAK.fetch_max(ACTIVE.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
        Ok((Self(child), input))
    }

    pub fn poll(&mut self) -> io::Result<Option<ExitStatus>> {
        self.0.try_wait()
    }

    pub fn wait(&mut self, cancelled: &AtomicBool) -> Option<i32> {
        while !cancelled.load(Ordering::Relaxed) {
            match self.poll() {
                Ok(Some(exit)) => return exit.code(),
                Ok(None) => thread::sleep(Duration::from_millis(2)),
                Err(_) => break,
            }
        }
        None
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
        #[cfg(test)]
        ACTIVE.fetch_sub(1, Ordering::SeqCst);
    }
}

pub(super) fn batch(
    terms: &[String],
    inputs: &[&[u8]],
    cancelled: &AtomicBool,
) -> (Vec<bool>, bool) {
    let mut ends = Vec::with_capacity(inputs.len());
    let mut lines = 0;
    for bytes in inputs {
        lines += bytes.iter().filter(|byte| **byte == b'\n').count();
        lines += usize::from(!bytes.is_empty() && !bytes.ends_with(b"\n"));
        ends.push(lines);
    }
    let mut matches = vec![false; inputs.len()];
    let Ok((mut process, mut input)) = Process::spawn(terms, false) else {
        return (matches, false);
    };
    let output = process.0.stdout.take().expect("piped grep stdout");
    let complete = thread::scope(|scope| {
        let writer = scope.spawn(move || {
            for bytes in inputs {
                if cancelled.load(Ordering::Relaxed) {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                input.write_all(bytes)?;
                if !bytes.is_empty() && !bytes.ends_with(b"\n") {
                    input.write_all(b"\n")?;
                }
            }
            Ok::<_, io::Error>(())
        });
        let reader = scope.spawn(|| scan_output(BufReader::new(output), &ends, &mut matches));
        let status = process.wait(cancelled);
        drop(process);
        let written = writer.join().is_ok_and(|result| result.is_ok());
        let scanned = reader.join().is_ok_and(|result| result.is_ok());
        matches!(status, Some(0 | 1)) && written && scanned
    });
    (matches, complete)
}

/// The output line can be arbitrarily long. Keep only the numeric prefix, and
/// discard everything after the colon in bounded chunks.
fn scan_output(mut output: impl BufRead, ends: &[usize], matches: &mut [bool]) -> io::Result<()> {
    let mut prefix = Some(0usize);
    let mut target = 0;
    loop {
        let bytes = output.fill_buf()?;
        if bytes.is_empty() {
            return Ok(());
        }
        let mut at = 0;
        while at < bytes.len() {
            if let Some(line) = prefix {
                let byte = bytes[at];
                at += 1;
                if byte.is_ascii_digit() {
                    prefix = Some(
                        line.saturating_mul(10)
                            .saturating_add(usize::from(byte - b'0')),
                    );
                } else if byte == b':' && line > 0 && line <= ends.last().copied().unwrap_or(0) {
                    while ends[target] < line {
                        target += 1;
                    }
                    matches[target] = true;
                    prefix = None;
                } else {
                    return Err(io::ErrorKind::InvalidData.into());
                }
            } else if let Some(next) = bytes[at..].iter().position(|byte| *byte == b'\n') {
                at += next + 1;
                prefix = Some(0);
            } else {
                at = bytes.len();
            }
        }
        output.consume(at);
    }
}

pub(super) fn single(terms: &[String], bytes: &[u8], cancelled: &AtomicBool) -> Option<bool> {
    let (mut process, mut input) = Process::spawn(terms, true).ok()?;
    thread::scope(|scope| {
        let writer = scope.spawn(move || input.write_all(bytes));
        let status = process.wait(cancelled);
        drop(process);
        let written = writer.join().is_ok_and(|result| result.is_ok());
        match status {
            Some(0) => Some(true), // grep -q can close its pipe at the first match.
            Some(1) if written => Some(false),
            _ => None,
        }
    })
}
