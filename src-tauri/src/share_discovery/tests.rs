use super::*;
use std::{cell::RefCell, time::Duration};

type ObservationsByTarget = Vec<(Target, Observations)>;
#[derive(Default)]
struct FakePlatform(RefCell<ObservationsByTarget>);

impl Platform for FakePlatform {
    fn candidates(&self, target: Target, _: Instant) -> Result<Observations, Reason> {
        Ok(self
            .0
            .borrow()
            .iter()
            .find(|(id, _)| *id == target)
            .map_or_else(Vec::new, |(_, rows)| rows.clone()))
    }
}

fn example(route: Route, path: &str, version: &str) -> Installation {
    Installation::new(
        route,
        PathBuf::from(path),
        version.into(),
        b"synthetic code identity",
        AGENT_UNVERIFIED,
    )
}

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(2)
}

#[test]
fn the_same_process_rechecks_installation_and_version_changes() {
    let platform = FakePlatform::default();
    let probe = || collect(&platform, Target::Codex, deadline());
    assert_eq!(probe(), Probe::NotInstalled);

    let desktop = example(Route::Desktop, "Codex.app", "1.0.0");
    platform
        .0
        .replace(vec![(Target::Codex, vec![Ok(Some(desktop.clone()))])]);
    assert_eq!(probe(), Probe::Installed(vec![desktop.clone()]));

    let upgraded = example(Route::Desktop, "Codex.app", "1.1.0");
    assert_ne!(desktop.identity, upgraded.identity);
    platform
        .0
        .replace(vec![(Target::Codex, vec![Ok(Some(upgraded.clone()))])]);
    assert_eq!(probe(), Probe::Installed(vec![upgraded]));

    platform.0.borrow_mut().clear();
    assert_eq!(probe(), Probe::NotInstalled);
}

#[test]
fn duplicates_and_failed_variants_preserve_verified_installations() {
    let desktop = example(Route::Desktop, "Codex.app", "1.0.0");
    let cli = example(Route::Cli, "bin/codex", "1.0.0");
    let platform = FakePlatform(RefCell::new(vec![
        (
            Target::Codex,
            vec![
                Ok(Some(cli.clone())),
                Err(Reason::IdentityUnverified),
                Ok(Some(desktop.clone())),
                Ok(Some(desktop.clone())),
            ],
        ),
        (Target::Wechat, vec![Err(Reason::ProbeFailed)]),
    ]));
    assert_eq!(
        collect(&platform, Target::Codex, deadline()),
        Probe::Installed(vec![desktop, cli]),
    );
    assert_eq!(
        collect(&platform, Target::Wechat, deadline()),
        Probe::Failed(Reason::ProbeFailed),
    );
    assert_eq!(
        collect(&platform, Target::Teams, deadline()),
        Probe::NotInstalled
    );
}

#[test]
fn an_expired_probe_cannot_start_or_return_a_late_candidate() {
    struct Slow;
    impl Platform for Slow {
        fn candidates(&self, _: Target, deadline: Instant) -> Result<Observations, Reason> {
            std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
            Ok(vec![Ok(Some(example(Route::Cli, "bin/codex", "1.0.0")))])
        }
    }
    let platform = FakePlatform::default();
    assert_eq!(
        collect(&platform, Target::Codex, Instant::now()),
        Probe::Failed(Reason::ProbeTimeout),
    );
    assert_eq!(
        collect(
            &Slow,
            Target::Codex,
            Instant::now() + Duration::from_millis(25)
        ),
        Probe::Failed(Reason::ProbeTimeout),
    );
}

#[test]
fn all_platform_probes_obey_an_expired_deadline() {
    for target in Target::ALL {
        assert_eq!(
            probe(target, Instant::now()),
            Probe::Failed(Reason::ProbeTimeout)
        );
    }
}
