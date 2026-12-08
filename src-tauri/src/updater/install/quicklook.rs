use crate::updater::bundle;
use std::{
    ffi::OsStr,
    fmt,
    io::{self, Read},
    os::fd::AsRawFd,
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const PROTOCOL: &str = "com.apple.quicklook.preview";
const REFRESH_TIMEOUT: Duration = Duration::from_secs(6);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(2);
const SETTLE_DELAY: Duration = Duration::from_millis(250);
const OUTPUT_LIMIT: usize = 256 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Registration {
    NoMatches,
    OtherCopy,
    WrongVersion,
    Superseded,
    Current,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum RefreshError {
    Query(io::ErrorKind),
    Add(io::ErrorKind),
    Output,
    Unconfirmed(Registration),
}

impl fmt::Display for RefreshError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Query(error) => write!(f, "pluginkit query failed ({error})"),
            Self::Add(error) => write!(f, "pluginkit add failed ({error})"),
            Self::Output => f.write_str("unrecognized pluginkit query output"),
            Self::Unconfirmed(result) => write!(f, "registration readback was {result:?}"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Request<'a> {
    Query,
    Add(&'a Path),
}

pub(super) fn refresh(path: &Path, version: &str) -> Result<(), RefreshError> {
    let deadline = Instant::now() + REFRESH_TIMEOUT;
    refresh_with(
        path,
        version,
        |request| {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let mut command = Command::new("/usr/bin/pluginkit");
            command.env("LC_ALL", "C");
            match request {
                Request::Query => {
                    command.args([
                        "-m",
                        "-A",
                        "-D",
                        "-v",
                        "-v",
                        "-i",
                        bundle::EXTENSION_ID,
                        "-p",
                        PROTOCOL,
                    ]);
                }
                Request::Add(path) => {
                    command.args([OsStr::new("-a"), path.as_os_str()]);
                }
            }
            bounded_output(&mut command, remaining.min(COMMAND_TIMEOUT))
        },
        || thread::sleep(SETTLE_DELAY.min(deadline.saturating_duration_since(Instant::now()))),
    )
}

fn refresh_with(
    path: &Path,
    version: &str,
    mut run: impl FnMut(Request<'_>) -> io::Result<Vec<u8>>,
    mut settle: impl FnMut(),
) -> Result<(), RefreshError> {
    let query = |run: &mut dyn FnMut(Request<'_>) -> io::Result<Vec<u8>>| {
        let output = run(Request::Query).map_err(|error| RefreshError::Query(error.kind()))?;
        registration(&output, path, version)
    };
    let mut observed = query(&mut run)?;
    if observed == Registration::Current {
        return Ok(());
    }
    for _ in 0..2 {
        run(Request::Add(path)).map_err(|error| RefreshError::Add(error.kind()))?;
        observed = query(&mut run)?;
        if observed == Registration::Current {
            return Ok(());
        }
        // One settled readback distinguishes asynchronous discovery from a
        // successful *command* that did not register the replacement bundle.
        settle();
        observed = query(&mut run)?;
        if observed == Registration::Current {
            return Ok(());
        }
    }
    Err(RefreshError::Unconfirmed(observed))
}

fn registration(
    output: &[u8],
    installed: &Path,
    expected: &str,
) -> Result<Registration, RefreshError> {
    let report = std::str::from_utf8(output).map_err(|_| RefreshError::Output)?;
    if report.trim() == "(no matches)" {
        return Ok(Registration::NoMatches);
    }
    let mut lines = report
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .peekable();
    let mut best = Registration::NoMatches;
    while let Some(header) = lines.next() {
        if best != Registration::NoMatches
            && header.strip_prefix('(').is_some_and(|footer| {
                footer.ends_with(" plug-in)") || footer.ends_with(" plug-ins)")
            })
            && lines.peek().is_none()
        {
            break;
        }
        let superseded = header.starts_with('=');
        let version = header
            .trim_start_matches(['+', '-', '=', '!', '?', ' '])
            .strip_prefix(bundle::EXTENSION_ID)
            .and_then(|row| row.strip_prefix('(')?.strip_suffix(')'))
            .filter(|value| !value.is_empty() && !value.contains(['(', ')']))
            .ok_or(RefreshError::Output)?;
        let (mut path, mut sdk) = (None, None);
        while let Some((field, value)) = lines
            .peek()
            .and_then(|line| line.split_once('='))
            .filter(|(field, _)| !field.trim().is_empty())
        {
            match field.trim() {
                "Path" if path.replace(Path::new(value.trim())).is_some() => {
                    return Err(RefreshError::Output)
                }
                "SDK" if sdk.replace(value.trim()).is_some() => return Err(RefreshError::Output),
                _ => {}
            }
            lines.next();
        }
        let path = path
            .filter(|path| path.is_absolute())
            .ok_or(RefreshError::Output)?;
        if sdk != Some(PROTOCOL) {
            return Err(RefreshError::Output);
        }
        let observed = if path != installed {
            Registration::OtherCopy
        } else if version != expected {
            Registration::WrongVersion
        } else if superseded {
            Registration::Superseded
        } else {
            // A user election to ignore the installed extension is still a
            // valid registration. This workflow never changes that election.
            Registration::Current
        };
        best = best.max(observed);
    }
    if best == Registration::NoMatches {
        Err(RefreshError::Output)
    } else {
        Ok(best)
    }
}

fn bounded_output(command: &mut Command, timeout: Duration) -> io::Result<Vec<u8>> {
    let deadline = Instant::now() + timeout;
    if timeout.is_zero() {
        return Err(io::ErrorKind::TimedOut.into());
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let result = (|| {
        let mut stdout = child.stdout.take().unwrap();
        let fd = stdout.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
            return Err(io::Error::last_os_error());
        }
        let mut output = Vec::new();
        let mut scratch = [0; 4096];
        let mut exited = false;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            match stdout.read(&mut scratch) {
                Ok(0) => {}
                Ok(count) => {
                    if output.len() + count > OUTPUT_LIMIT {
                        return Err(io::ErrorKind::InvalidData.into());
                    }
                    output.extend_from_slice(&scratch[..count]);
                    continue;
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {}
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
            if exited {
                return Ok(output);
            }
            if let Some(status) = child.try_wait()? {
                if !status.success() {
                    return Err(io::Error::other("command failed"));
                }
                // Drain the last bytes after observing the child exit.
                exited = true;
            } else {
                thread::sleep(remaining.min(Duration::from_millis(20)));
            }
        }
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    const INSTALLED: &str = "/Applications/QuickFile.app/Contents/PlugIns/QuickFileQuickLook.appex";
    const OTHER: &str =
        "/Users/example/Applications/QuickFile.app/Contents/PlugIns/QuickFileQuickLook.appex";

    fn row(tag: &str, version: &str, path: &str) -> String {
        format!(
            " {tag} {}({version})\n\tPath = {path}\n\tSDK = {PROTOCOL}\n\n",
            bundle::EXTENSION_ID
        )
    }

    #[test]
    fn readback_checks_path_version_and_registration_without_changing_election() {
        let path = Path::new(INSTALLED);
        assert_eq!(
            registration(b"  (no matches)\n", path, "0.4.0"),
            Ok(Registration::NoMatches)
        );
        for (row, expected) in [
            (row("+", "0.4.0", OTHER), Registration::OtherCopy),
            (row("+", "0.3.1", INSTALLED), Registration::WrongVersion),
            (row("=", "0.4.0", INSTALLED), Registration::Superseded),
            (row("-", "0.4.0", INSTALLED), Registration::Current),
        ] {
            assert_eq!(registration(row.as_bytes(), path, "0.4.0"), Ok(expected));
        }
        let mixed = row("+", "0.4.0", OTHER)
            + &row("=", "0.3.1", INSTALLED)
            + &row("-", "0.4.0", INSTALLED)
            + " (3 plug-ins)\n";
        assert_eq!(
            registration(mixed.as_bytes(), path, "0.4.0"),
            Ok(Registration::Current)
        );
        assert_eq!(
            registration(b"pluginkit: transient error\n", path, "0.4.0"),
            Err(RefreshError::Output)
        );
    }

    #[test]
    fn successful_add_without_readback_readds_the_same_installed_path() {
        let path = Path::new(INSTALLED);
        let absent = b"  (no matches)\n".to_vec();
        let mut commands = VecDeque::from([
            (Request::Query, row("+", "0.3.1", INSTALLED).into_bytes()),
            (Request::Add(path), vec![]),
            (Request::Query, absent.clone()),
            (Request::Query, absent),
            (Request::Add(path), vec![]),
            (Request::Query, row("", "0.4.0", INSTALLED).into_bytes()),
        ]);
        let mut settled = 0;
        assert_eq!(
            refresh_with(
                path,
                "0.4.0",
                |request| {
                    let (expected, stdout) = commands.pop_front().unwrap();
                    assert_eq!(request, expected);
                    Ok(stdout)
                },
                || settled += 1
            ),
            Ok(())
        );
        assert_eq!(settled, 1);
        assert!(commands.is_empty());
    }

    #[test]
    fn persistent_no_matches_is_retryable_and_capped_at_two_adds() {
        let mut adds = 0;
        let mut queries = 0;
        let result = refresh_with(
            Path::new(INSTALLED),
            "0.4.0",
            |request| {
                match request {
                    Request::Add(_) => adds += 1,
                    Request::Query => queries += 1,
                }
                Ok(b"(no matches)\n".to_vec())
            },
            || {},
        );
        assert_eq!(
            result,
            Err(RefreshError::Unconfirmed(Registration::NoMatches))
        );
        assert_eq!((adds, queries), (2, 5));
    }

    #[test]
    fn command_capture_has_a_timeout_and_an_output_limit() {
        let start = Instant::now();
        let stuck = bounded_output(
            Command::new("/bin/sleep").arg("5"),
            Duration::from_millis(80),
        );
        assert_eq!(stuck.unwrap_err().kind(), io::ErrorKind::TimedOut);
        assert!(start.elapsed() < Duration::from_secs(2));
        let flood = bounded_output(&mut Command::new("/usr/bin/yes"), Duration::from_secs(2));
        assert_eq!(flood.unwrap_err().kind(), io::ErrorKind::InvalidData);
    }
}
