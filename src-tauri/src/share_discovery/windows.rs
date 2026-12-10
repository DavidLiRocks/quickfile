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

// Codex and Slack use the package families from their Microsoft Store
// entries. Teams uses the family of Microsoft's x64 Teams MSIX.
fn package_family(target: Target) -> Option<&'static str> {
    match target {
        Target::Codex => Some("OpenAI.Codex_2p2nqsd0c76g0"),
        Target::Slack => Some("91750D7E.Slack_8she8kybcnzg4"),
        Target::Teams => Some("MSTeams_8wekyb3d8bbwe"),
        _ => None,
    }
}

pub(super) struct Windows;

impl Platform for Windows {
    fn candidates(&self, target: Target, deadline: Instant) -> Result<Observations, Reason> {
        let family = package_family(target).ok_or(Reason::IdentityUnverified)?;
        let capabilities = if target == Target::Codex {
            AGENT_UNVERIFIED
        } else {
            Capabilities::Message {
                compose: Capability::Unverified,
            }
        };
        registered_packages(family, deadline)?
            .into_iter()
            .map(|package| {
                check_deadline(deadline)?;
                Ok(package.and_then(|(name, flags)| {
                    inspect_package(family, &name, flags, capabilities, |name| {
                        package_path(name, deadline)
                    })
                    .map(Some)
                }))
            })
            .collect()
    }
}

type PackageRecord = Result<(String, u32), Reason>;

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

    #[test]
    fn official_package_variants_keep_share_actions_unverified() {
        for (target, name, capabilities) in [
            (
                Target::Codex,
                "OpenAI.Codex_42.1.3.0_x64__2p2nqsd0c76g0",
                AGENT_UNVERIFIED,
            ),
            (
                Target::Slack,
                "91750D7E.Slack_42.1.3.0_x64__8she8kybcnzg4",
                Capabilities::Message {
                    compose: Capability::Unverified,
                },
            ),
            (
                Target::Teams,
                "MSTeams_42.1.3.0_x64__8wekyb3d8bbwe",
                Capabilities::Message {
                    compose: Capability::Unverified,
                },
            ),
        ] {
            let result = inspect_package(
                package_family(target).unwrap(),
                name,
                0,
                capabilities,
                |full_name| {
                    assert_eq!(full_name, name);
                    Ok(PathBuf::from(r"C:\Synthetic WindowsApps").join(full_name))
                },
            );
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
        let family = package_family(Target::Teams).unwrap();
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
