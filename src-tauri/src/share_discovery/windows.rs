use super::*;
use std::{ffi::OsString, os::windows::ffi::OsStringExt, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS},
    Storage::Packaging::Appx::{
        FindPackagesByPackageFamily, GetPackagePathByFullName, PACKAGE_FILTER_HEAD,
        PACKAGE_PROPERTY_DEVELOPMENT_MODE,
    },
};

struct DesktopPackage {
    name: &'static str,
    publisher_id: &'static str,
    capabilities: Capabilities,
}

// Microsoft Store product 9PLM9XGG6VKS identifies the Codex x64 package.
const CODEX: DesktopPackage = DesktopPackage {
    name: "OpenAI.Codex",
    publisher_id: "2p2nqsd0c76g0",
    capabilities: AGENT_UNVERIFIED,
};

const MESSAGE_UNVERIFIED: Capabilities = Capabilities::Message {
    compose: Capability::Unverified,
};

// These identities come from the vendors' official x64 MSIX packages.
const TEAMS: DesktopPackage = DesktopPackage {
    name: "MSTeams",
    publisher_id: "8wekyb3d8bbwe",
    capabilities: MESSAGE_UNVERIFIED,
};
const SLACK: DesktopPackage = DesktopPackage {
    name: "com.tinyspeck.slackdesktop",
    publisher_id: "8yrtsj140pw4g",
    capabilities: MESSAGE_UNVERIFIED,
};

const MAX_NAMES: u32 = 32;
const MAX_WIDE_PATH: u32 = 32_768;

pub(super) struct Windows;

impl Platform for Windows {
    fn candidates(&self, target: Target, deadline: Instant) -> Result<Observations, Reason> {
        check_deadline(deadline)?;
        let package = match target {
            Target::Codex => &CODEX,
            Target::Teams => &TEAMS,
            Target::Slack => &SLACK,
            _ => return Err(Reason::IdentityUnverified),
        };
        let family: Vec<u16> = format!("{}_{}", package.name, package.publisher_id)
            .encode_utf16()
            .chain([0])
            .collect();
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
        if status != ERROR_SUCCESS || count as usize > names.len() || length as usize > buffer.len()
        {
            return Err(Reason::ProbeFailed);
        }
        names
            .into_iter()
            .zip(flags)
            .take(count as usize)
            .map(|(name, flags)| {
                check_deadline(deadline)?;
                if flags & PACKAGE_PROPERTY_DEVELOPMENT_MODE != 0 {
                    return Ok(Err(Reason::IdentityUnverified));
                }
                let observation = read_name(&buffer[..length as usize], name)
                    .and_then(|name| inspect_package(package, name, deadline));
                Ok(observation)
            })
            .collect()
    }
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
    package: &DesktopPackage,
    name: &[u16],
    deadline: Instant,
) -> Result<Option<Installation>, Reason> {
    let name = String::from_utf16(name).map_err(|_| Reason::ProbeFailed)?;
    let Some(version) = package_version(package, &name) else {
        return Err(Reason::IdentityUnverified);
    };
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
    let path = PathBuf::from(OsString::from_wide(&path[..length as usize - 1]));
    if !path.is_absolute() {
        return Err(Reason::ProbeFailed);
    }
    Ok(Some(Installation::new(
        Route::Desktop,
        path,
        version.to_owned(),
        name.as_bytes(),
        package.capabilities,
    )))
}

fn package_version<'a>(package: &DesktopPackage, full_name: &'a str) -> Option<&'a str> {
    let mut fields = full_name.split('_');
    let name = fields.next()?;
    let version = fields.next()?;
    let architecture = fields.next()?;
    let resource = fields.next()?;
    let publisher = fields.next()?;
    (name.eq_ignore_ascii_case(package.name)
        && architecture == "x64"
        && resource.is_empty()
        && publisher == package.publisher_id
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
    fn package_identity_checks_publisher_architecture_and_version() {
        assert_eq!(
            package_version(&CODEX, "OpenAI.Codex_42.1.3.0_x64__2p2nqsd0c76g0"),
            Some("42.1.3.0")
        );
        for other in [
            "OpenAI.Codex_42.1.3.0_x64__testpublisher",
            "OpenAI.Codex_42.1.3.0_arm64__2p2nqsd0c76g0",
            "OpenAI.Codex_42.1.3.0_x64_en-us_2p2nqsd0c76g0",
            "OpenAI.Codex_Preview_x64__2p2nqsd0c76g0",
            "OpenAI.ChatGPT_42.1.3.0_x64__2p2nqsd0c76g0",
        ] {
            assert_eq!(package_version(&CODEX, other), None);
        }
    }

    #[test]
    fn windows_message_package_identities_match_the_verified_distributions() {
        let teams = "MSTeams_26304.1215.5447.8183_x64__8wekyb3d8bbwe";
        let slack = "com.tinyspeck.slackdesktop_4.53.304.0_x64__8yrtsj140pw4g";
        assert_eq!(package_version(&TEAMS, teams), Some("26304.1215.5447.8183"));
        assert_eq!(package_version(&SLACK, slack), Some("4.53.304.0"));
        assert_eq!(TEAMS.capabilities, MESSAGE_UNVERIFIED);
        assert_eq!(SLACK.capabilities, MESSAGE_UNVERIFIED);

        for other in [
            slack,
            "MicrosoftTeams_26304.1215.5447.8183_x64__8wekyb3d8bbwe",
            "MSTeams_26304.1215.5447.8183_arm64__8wekyb3d8bbwe",
            "MSTeams_26304.1215.5447.8183_x64_en-us_8wekyb3d8bbwe",
            "MSTeams_26304.1215.+5447.8183_x64__8wekyb3d8bbwe",
            "MSTeams_26304.1215.65536.8183_x64__8wekyb3d8bbwe",
            "MSTeams_26304.1215.5447.8183_x64__8yrtsj140pw4g",
        ] {
            assert_eq!(package_version(&TEAMS, other), None);
        }
        assert_eq!(package_version(&SLACK, teams), None);
        assert_eq!(
            package_version(
                &SLACK,
                "com.tinyspeck.slackdesktop_4.53.304.0_x64__8wekyb3d8bbwe"
            ),
            None
        );
    }

    #[test]
    #[ignore = "requires both verified Windows x64 MSIX packages installed for the current user"]
    fn official_windows_message_installations_are_discovery_only() {
        use contracts::{
            ActionAvailability, ActionCapability, ShareAction, ShareErrorCode, TargetId,
        };

        for (target, id, package) in [
            (Target::Teams, TargetId::Teams, &TEAMS),
            (Target::Slack, TargetId::Slack, &SLACK),
        ] {
            let deadline = Instant::now() + std::time::Duration::from_secs(1);
            let installed = probe(target, deadline);
            let Probe::Installed(installations) = &installed else {
                panic!("expected a registered x64 package for {}", package.name);
            };
            assert!(installations.iter().all(|installation| {
                installation.route == Route::Desktop
                    && installation.path.is_absolute()
                    && installation.capabilities == MESSAGE_UNVERIFIED
            }));
            let adapter::Probe::Installed(candidate) = unavailable_candidate(id, installed) else {
                panic!("expected to expose the registered package");
            };
            assert_eq!(candidate.target.target_id, id);
            assert_eq!(
                candidate.target.actions,
                vec![ActionCapability {
                    action: ShareAction::MessageCompose,
                    support: ActionAvailability::Unavailable {
                        reason: ShareErrorCode::TargetUnverified,
                    },
                }]
            );
        }
    }
}
