use super::*;
use std::{ffi::OsString, os::windows::ffi::OsStringExt, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS},
    Storage::Packaging::Appx::{
        FindPackagesByPackageFamily, GetPackagePathByFullName, PACKAGE_FILTER_HEAD,
        PACKAGE_PROPERTY_DEVELOPMENT_MODE,
    },
};

// #79 links OpenAI's package-based detection. Microsoft Store product
// 9PLM9XGG6VKS confirms this package family and the x64 desktop variant.
const CODEX_FAMILY: &str = "OpenAI.Codex_2p2nqsd0c76g0";
const MAX_NAMES: u32 = 32;
const MAX_WIDE_PATH: u32 = 32_768;

pub(super) struct Windows;

impl Platform for Windows {
    fn candidates(&self, target: Target, deadline: Instant) -> Result<Observations, Reason> {
        if target != Target::Codex {
            return Err(Reason::IdentityUnverified);
        }
        let family: Vec<u16> = CODEX_FAMILY.encode_utf16().chain([0]).collect();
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
        names
            .into_iter()
            .zip(flags)
            .take(count as usize)
            .map(|(name, flags)| {
                check_deadline(deadline)?;
                if flags & PACKAGE_PROPERTY_DEVELOPMENT_MODE != 0 {
                    return Ok(Err(Reason::IdentityUnverified));
                }
                let observation =
                    read_name(&buffer, name).and_then(|name| inspect_package(name, deadline));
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

fn inspect_package(name: &[u16], deadline: Instant) -> Result<Option<Installation>, Reason> {
    let name = String::from_utf16(name).map_err(|_| Reason::ProbeFailed)?;
    let Some(version) = package_version(&name) else {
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
        AGENT_UNVERIFIED,
    )))
}

fn package_version(full_name: &str) -> Option<&str> {
    let mut fields = full_name.split('_');
    let name = fields.next()?;
    let version = fields.next()?;
    let architecture = fields.next()?;
    let resource = fields.next()?;
    let publisher = fields.next()?;
    (name.eq_ignore_ascii_case("OpenAI.Codex")
        && architecture == "x64"
        && resource.is_empty()
        && publisher == "2p2nqsd0c76g0"
        && fields.next().is_none()
        && version.split('.').count() == 4
        && version.split('.').all(|part| part.parse::<u16>().is_ok()))
    .then_some(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn package_identity_checks_publisher_architecture_and_version() {
        assert_eq!(
            package_version("OpenAI.Codex_42.1.3.0_x64__2p2nqsd0c76g0"),
            Some("42.1.3.0")
        );
        for other in [
            "OpenAI.Codex_42.1.3.0_x64__testpublisher",
            "OpenAI.Codex_42.1.3.0_arm64__2p2nqsd0c76g0",
            "OpenAI.Codex_42.1.3.0_x64_en-us_2p2nqsd0c76g0",
            "OpenAI.Codex_Preview_x64__2p2nqsd0c76g0",
            "OpenAI.ChatGPT_42.1.3.0_x64__2p2nqsd0c76g0",
        ] {
            assert_eq!(package_version(other), None);
        }
    }
}
