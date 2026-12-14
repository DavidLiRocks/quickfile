use super::*;
use std::{ffi::OsString, os::windows::ffi::OsStringExt, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS},
    Storage::Packaging::Appx::{
        FindPackagesByPackageFamily, GetPackagePathByFullName, PACKAGE_FILTER_HEAD,
        PACKAGE_PROPERTY_DEVELOPMENT_MODE,
    },
};

const MAX_NAMES: u32 = 32;
const MAX_WIDE_PATH: u32 = 32_768;

const SLACK_STORE: &str = "91750D7E.Slack_8she8kybcnzg4";
const SLACK_DIRECT: &str = "com.tinyspeck.slackdesktop_8yrtsj140pw4g";
const MESSAGE_UNVERIFIED: Capabilities = Capabilities::Message {
    compose: Capability::Unverified,
};

fn package_families(target: Target) -> &'static [&'static str] {
    match target {
        Target::Codex => &["OpenAI.Codex_2p2nqsd0c76g0"],
        Target::Slack => &[SLACK_STORE, SLACK_DIRECT],
        Target::Teams => &["MSTeams_8wekyb3d8bbwe"],
        _ => &[],
    }
}

type PackageRecord = Result<(String, u32), Reason>;
type QueryPackages = fn(&str, Instant) -> Result<Vec<PackageRecord>, Reason>;
type ResolvePackagePath = fn(&str, Instant) -> Result<PathBuf, Reason>;

pub(super) struct Windows {
    query_packages: QueryPackages,
    resolve_package_path: ResolvePackagePath,
}

impl Windows {
    pub(super) fn new() -> Self {
        Self {
            query_packages: registered_packages,
            resolve_package_path: package_path,
        }
    }
}

impl Platform for Windows {
    fn candidates(&self, target: Target, deadline: Instant) -> Result<Observations, Reason> {
        let families = package_families(target);
        if families.is_empty() {
            return Err(Reason::IdentityUnverified);
        }
        let capabilities = match target {
            Target::Codex => AGENT_UNVERIFIED,
            _ => MESSAGE_UNVERIFIED,
        };
        let mut observations = Vec::new();
        for &family in families {
            check_deadline(deadline)?;
            match (self.query_packages)(family, deadline) {
                Ok(packages) => {
                    observations.extend(packages.into_iter().map(|package| {
                        check_deadline(deadline)?;
                        let (name, flags) = package?;
                        inspect_package(family, &name, flags, capabilities, |name| {
                            (self.resolve_package_path)(name, deadline)
                        })
                        .map(Some)
                    }));
                }
                Err(reason) => observations.push(Err(reason)),
            }
        }
        Ok(observations)
    }
}

fn registered_packages(family: &str, deadline: Instant) -> Result<Vec<PackageRecord>, Reason> {
    let family: Vec<u16> = family.encode_utf16().chain([0]).collect();
    let mut count = 0;
    let mut length = 0;
    let status = unsafe {
        FindPackagesByPackageFamily(
            family.as_ptr(),
            PACKAGE_FILTER_HEAD,
            &mut count,
            null_mut(),
            &mut length,
            null_mut(),
            null_mut(),
        )
    };
    if status == ERROR_SUCCESS && count == 0 {
        return Ok(Vec::new());
    }
    if status != ERROR_INSUFFICIENT_BUFFER
        || !(1..=MAX_NAMES).contains(&count)
        || !(1..=MAX_WIDE_PATH).contains(&length)
    {
        return Err(Reason::ProbeFailed);
    }
    check_deadline(deadline)?;

    let mut names = vec![null_mut(); count as usize];
    let mut flags = vec![0; count as usize];
    let mut buffer = vec![0u16; length as usize];
    let status = unsafe {
        FindPackagesByPackageFamily(
            family.as_ptr(),
            PACKAGE_FILTER_HEAD,
            &mut count,
            names.as_mut_ptr(),
            &mut length,
            buffer.as_mut_ptr(),
            flags.as_mut_ptr(),
        )
    };
    if status != ERROR_SUCCESS || count as usize > names.len() {
        return Err(Reason::ProbeFailed);
    }
    Ok(names
        .into_iter()
        .zip(flags)
        .take(count as usize)
        .map(|(name, flags)| {
            let name = read_name(&buffer, name)?;
            let name = String::from_utf16(name).map_err(|_| Reason::ProbeFailed)?;
            Ok((name, flags))
        })
        .collect())
}

fn read_name(buffer: &[u16], name: *const u16) -> Result<&[u16], Reason> {
    let offset = (name as usize)
        .checked_sub(buffer.as_ptr() as usize)
        .filter(|offset| offset % size_of::<u16>() == 0)
        .ok_or(Reason::ProbeFailed)?
        / size_of::<u16>();
    let tail = buffer.get(offset..).ok_or(Reason::ProbeFailed)?;
    let end = tail
        .iter()
        .position(|&unit| unit == 0)
        .ok_or(Reason::ProbeFailed)?;
    Ok(&tail[..end])
}

fn inspect_package(
    family: &str,
    name: &str,
    flags: u32,
    capabilities: Capabilities,
    resolve_path: impl FnOnce(&str) -> Result<PathBuf, Reason>,
) -> Result<Installation, Reason> {
    if flags & PACKAGE_PROPERTY_DEVELOPMENT_MODE != 0 {
        return Err(Reason::IdentityUnverified);
    }
    let version = package_version(family, name).ok_or(Reason::IdentityUnverified)?;
    let path = resolve_path(name)?;
    if !path.is_absolute() {
        return Err(Reason::ProbeFailed);
    }
    Ok(Installation::new(
        Route::Desktop,
        path,
        version.to_owned(),
        name.as_bytes(),
        capabilities,
    ))
}

fn package_path(name: &str, deadline: Instant) -> Result<PathBuf, Reason> {
    let name_wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let mut length = 0;
    let status = unsafe { GetPackagePathByFullName(name_wide.as_ptr(), &mut length, null_mut()) };
    if status != ERROR_INSUFFICIENT_BUFFER || !(1..=MAX_WIDE_PATH).contains(&length) {
        return Err(Reason::ProbeFailed);
    }
    check_deadline(deadline)?;
    // WindowsApps often denies direct traversal. The AppModel API resolves the
    // installed package path from the registered identity for this user.
    let mut path = vec![0u16; length as usize];
    let status =
        unsafe { GetPackagePathByFullName(name_wide.as_ptr(), &mut length, path.as_mut_ptr()) };
    if status != ERROR_SUCCESS
        || length as usize > path.len()
        || length < 2
        || path[length as usize - 1] != 0
    {
        return Err(Reason::ProbeFailed);
    }
    Ok(PathBuf::from(OsString::from_wide(
        &path[..length as usize - 1],
    )))
}

fn package_version<'a>(family: &str, full_name: &'a str) -> Option<&'a str> {
    let (expected_name, expected_publisher) = family.split_once('_')?;
    let mut fields = full_name.split('_');
    let name = fields.next()?;
    let version = fields.next()?;
    let architecture = fields.next()?;
    let resource = fields.next()?;
    let publisher = fields.next()?;
    (name.eq_ignore_ascii_case(expected_name)
        && architecture == "x64"
        && resource.is_empty()
        && publisher == expected_publisher
        && fields.next().is_none()
        && version.split('.').count() == 4
        && version.split('.').all(|part| {
            part.bytes().all(|byte| byte.is_ascii_digit()) && part.parse::<u16>().is_ok()
        }))
    .then_some(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SLACK_STORE_NAME: &str = "91750D7E.Slack_42.1.3.0_x64__8she8kybcnzg4";
    const SLACK_DIRECT_NAME: &str = "com.tinyspeck.slackdesktop_42.1.3.0_x64__8yrtsj140pw4g";

    fn synthetic_slack(family: &str) -> Result<Vec<PackageRecord>, Reason> {
        let name = match family {
            SLACK_STORE => SLACK_STORE_NAME,
            SLACK_DIRECT => SLACK_DIRECT_NAME,
            _ => panic!("unexpected package family"),
        };
        Ok(vec![Ok((name.to_owned(), 0))])
    }

    fn synthetic_package_path(name: &str, _: Instant) -> Result<PathBuf, Reason> {
        Ok(PathBuf::from(r"C:\Synthetic WindowsApps").join(name))
    }

    fn expect_one_slack_target(query: QueryPackages, paths: &[&str]) {
        let deadline = Instant::now() + std::time::Duration::from_secs(5);
        let windows = Windows {
            query_packages: query,
            resolve_package_path: synthetic_package_path,
        };
        let Probe::Installed(installations) = collect(&windows, Target::Slack, deadline) else {
            panic!("expected at least one verified Slack distribution");
        };
        assert_eq!(installations.len(), paths.len());
        for path in paths {
            assert!(installations
                .iter()
                .any(|install| install.path.ends_with(path)));
        }
        assert_message_discovery_only(contracts::TargetId::Slack, Probe::Installed(installations));
    }

    fn assert_message_discovery_only(id: contracts::TargetId, probe: Probe) {
        use contracts::{ActionAvailability, ActionCapability, ShareAction, ShareErrorCode};
        let adapter::Probe::Installed(candidate) = unavailable_candidate(id, probe) else {
            panic!("expected a single installed message target");
        };
        assert_eq!(candidate.target.target_id, id);
        assert_eq!(
            candidate.target.actions,
            [ActionCapability {
                action: ShareAction::MessageCompose,
                support: ActionAvailability::Unavailable {
                    reason: ShareErrorCode::TargetUnverified,
                },
            }]
        );
    }

    #[test]
    fn both_slack_distributions_are_combined_into_one_discovery_target() {
        expect_one_slack_target(
            |family, _| synthetic_slack(family),
            &[SLACK_STORE_NAME, SLACK_DIRECT_NAME],
        );
        assert_eq!(package_version(SLACK_STORE, SLACK_DIRECT_NAME), None);
        assert_eq!(package_version(SLACK_DIRECT, SLACK_STORE_NAME), None);
    }

    #[test]
    fn failure_in_either_slack_package_query_preserves_the_other_installation() {
        expect_one_slack_target(
            |family, _| {
                if family == SLACK_STORE {
                    Err(Reason::ProbeFailed)
                } else {
                    synthetic_slack(family)
                }
            },
            &[SLACK_DIRECT_NAME],
        );
        expect_one_slack_target(
            |family, _| {
                if family == SLACK_DIRECT {
                    Err(Reason::ProbeFailed)
                } else {
                    synthetic_slack(family)
                }
            },
            &[SLACK_STORE_NAME],
        );
    }

    #[test]
    fn slack_query_failure_is_reported_when_the_other_distribution_is_absent() {
        let windows = Windows {
            query_packages: |family, _| {
                if family == SLACK_STORE {
                    Err(Reason::ProbeFailed)
                } else {
                    Ok(Vec::new())
                }
            },
            resolve_package_path: synthetic_package_path,
        };
        let deadline = Instant::now() + std::time::Duration::from_secs(5);
        assert_eq!(
            collect(&windows, Target::Slack, deadline),
            Probe::Failed(Reason::ProbeFailed)
        );
    }

    #[test]
    #[ignore = "requires the verified Teams, Slack Store, and Slack direct x64 packages for the current user"]
    fn official_windows_message_installations_are_discovery_only() {
        for (target, id, count) in [
            (Target::Teams, contracts::TargetId::Teams, 1),
            (Target::Slack, contracts::TargetId::Slack, 2),
        ] {
            let deadline = Instant::now() + std::time::Duration::from_secs(1);
            let installed = probe(target, deadline);
            let Probe::Installed(installations) = &installed else {
                panic!("expected installed official x64 packages for {target:?}");
            };
            assert!(installations.iter().all(|installation| {
                installation.route == Route::Desktop
                    && installation.capabilities == MESSAGE_UNVERIFIED
            }));
            assert!(installations.len() >= count);
            for family in package_families(target) {
                assert!(
                    registered_packages(family, deadline)
                        .unwrap()
                        .into_iter()
                        .any(|record| {
                            record.is_ok_and(|(name, flags)| {
                                inspect_package(family, &name, flags, MESSAGE_UNVERIFIED, |name| {
                                    package_path(name, deadline)
                                })
                                .is_ok()
                            })
                        }),
                    "expected a usable registration for {family}"
                );
            }
            assert_message_discovery_only(id, installed);
        }
    }

    #[test]
    fn official_package_variants_keep_share_actions_unverified() {
        for (target, family, name, capabilities) in [
            (
                Target::Codex,
                package_families(Target::Codex)[0],
                "OpenAI.Codex_42.1.3.0_x64__2p2nqsd0c76g0",
                AGENT_UNVERIFIED,
            ),
            (
                Target::Slack,
                SLACK_STORE,
                SLACK_STORE_NAME,
                MESSAGE_UNVERIFIED,
            ),
            (
                Target::Slack,
                SLACK_DIRECT,
                SLACK_DIRECT_NAME,
                MESSAGE_UNVERIFIED,
            ),
            (
                Target::Teams,
                package_families(Target::Teams)[0],
                "MSTeams_42.1.3.0_x64__8wekyb3d8bbwe",
                MESSAGE_UNVERIFIED,
            ),
        ] {
            let result = inspect_package(family, name, 0, capabilities, |full_name| {
                assert_eq!(full_name, name);
                Ok(PathBuf::from(r"C:\Synthetic WindowsApps").join(full_name))
            });
            let install = result.unwrap();
            assert_eq!(install.capabilities, capabilities);
            assert_eq!(install.version, "42.1.3.0");
            assert_eq!(install.route, Route::Desktop);
            let id = match target {
                Target::Codex => contracts::TargetId::Codex,
                Target::Slack => contracts::TargetId::Slack,
                Target::Teams => contracts::TargetId::Teams,
                _ => unreachable!(),
            };
            let adapter::Probe::Installed(candidate) =
                unavailable_candidate(id, Probe::Installed(vec![install]))
            else {
                panic!("verified package should be listed");
            };
            assert_eq!(candidate.target.target_id, id);
            assert!(!candidate.target.project_draft);
            assert!(candidate.target.actions.iter().all(|action| action.support
                == contracts::ActionAvailability::Unavailable {
                    reason: contracts::ShareErrorCode::TargetUnverified,
                }));
        }
    }

    #[test]
    fn rejects_other_publishers_architectures_resources_and_development_registration() {
        let family = package_families(Target::Teams)[0];
        for (name, flags) in [
            ("MSTeams_42.1.3.0_x64__testpublisher", 0),
            ("MSTeams_42.1.3.0_arm64__8wekyb3d8bbwe", 0),
            ("MSTeams_42.1.3.0_x64_en-us_8wekyb3d8bbwe", 0),
            ("MSTeams_42.1.3_x64__8wekyb3d8bbwe", 0),
            ("MSTeams_+42.1.3.0_x64__8wekyb3d8bbwe", 0),
            ("MicrosoftTeams_42.1.3.0_x64__8wekyb3d8bbwe", 0),
            (
                "MSTeams_42.1.3.0_x64__8wekyb3d8bbwe",
                PACKAGE_PROPERTY_DEVELOPMENT_MODE,
            ),
        ] {
            assert_eq!(
                inspect_package(family, name, flags, AGENT_UNVERIFIED, |_| {
                    panic!("unverified names must not resolve to an installation path")
                }),
                Err(Reason::IdentityUnverified),
            );
        }
    }

    #[test]
    fn querying_a_missing_family_through_appmodel_reports_no_installation() {
        let deadline = Instant::now() + std::time::Duration::from_secs(5);
        assert!(
            registered_packages("QuickFile.SyntheticShareTest_8wekyb3d8bbwe", deadline)
                .unwrap()
                .is_empty()
        );
    }
}
