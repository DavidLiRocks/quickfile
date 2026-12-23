pub(crate) mod file_handoff;
pub(crate) mod wechat;

use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use objc2::{
    class, msg_send,
    rc::{autoreleasepool, Retained},
    runtime::AnyObject,
    AnyThread,
};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSWorkspace};
use objc2_foundation::{NSDictionary, NSString};
use std::{ffi::c_void, path::Path, ptr};

#[link(name = "AppKit", kind = "framework")]
extern "C" {}

#[link(name = "Security", kind = "framework")]
extern "C" {
    fn SecRequirementCreateWithString(
        requirement: *const NSString,
        flags: u32,
        result: *mut *mut AnyObject,
    ) -> i32;
    fn SecStaticCodeCreateWithPath(
        url: *const AnyObject,
        flags: u32,
        result: *mut *mut AnyObject,
    ) -> i32;
    fn SecStaticCodeCheckValidity(
        code: *const AnyObject,
        flags: u32,
        requirement: *const AnyObject,
    ) -> i32;
    fn SecCodeCopySigningInformation(
        code: *const AnyObject,
        flags: u32,
        result: *mut *mut AnyObject,
    ) -> i32;
    static kSecCodeInfoUnique: *const c_void;
    static kSecCodeInfoPList: *const c_void;
}

// Security.framework validates the signed Info.plist and executable. The scan
// only identifies the install. Handoff-specific resources need their own checks.
const SKIP_RESOURCES: u32 = 1 << 2;
const NO_NETWORK: u32 = 1 << 29;
const REQUIREMENT_FAILED: i32 = -67050;
const CODE_UNSIGNED: i32 = -67062;
const SIGNATURE_FAILED: i32 = -67061;
const INFO_MISMATCH: i32 = -67030;

type Object = Retained<AnyObject>;

struct App {
    bundle: &'static str,
    team: &'static str,
    product: Option<(&'static str, &'static str)>,
    evidence_version: &'static str,
    capabilities: Capability,
}

const MESSAGE_FILE_ONLY: Capability = Capability::FileSharing;
const FEISHU: App = App {
    bundle: "com.electron.lark",
    team: "XY6NLV7YTS",
    product: Some(("Feishu", "Feishu")),
    evidence_version: "147.0.7727.149",
    capabilities: MESSAGE_FILE_ONLY,
};
const WECHAT: App = App {
    bundle: "com.tencent.xinWeChat",
    team: "5A4RE8SF68",
    product: None,
    evidence_version: "4.2.1",
    capabilities: MESSAGE_FILE_ONLY,
};
const MESSAGE_UNVERIFIED: Capability = Capability::Unverified;
const TEAMS: App = App {
    bundle: "com.microsoft.teams2",
    team: "UBF8T346G9",
    product: Some(("Microsoft Teams", "MSTeams")),
    evidence_version: "26304.1206.5384.1209",
    capabilities: MESSAGE_FILE_ONLY,
};
const SLACK: App = App {
    bundle: "com.tinyspeck.slackmacgap",
    team: "BQR82RBBHL",
    product: None,
    evidence_version: "4.53.304",
    capabilities: MESSAGE_UNVERIFIED,
};
const DINGTALK: App = App {
    bundle: "com.alibaba.DingTalkMac",
    team: "XN6U3EV979",
    product: None,
    evidence_version: "9.0.15",
    capabilities: MESSAGE_UNVERIFIED,
};

pub(super) struct Mac;

impl Platform for Mac {
    fn candidates(&self, target: Target, deadline: Instant) -> Result<Observations, Reason> {
        autoreleasepool(|_| {
            let app = match target {
                Target::Feishu => &FEISHU,
                Target::Wechat => &WECHAT,
                Target::Teams => &TEAMS,
                Target::Slack => &SLACK,
                Target::Dingtalk => &DINGTALK,
            };
            let observations: Vec<_> = app_paths(app.bundle)
                .into_iter()
                .map(|path| path.and_then(|path| inspect_app(&path, app, deadline)))
                .collect();
            Ok(observations)
        })
    }
}

fn app_paths(bundle: &str) -> Vec<Result<PathBuf, Reason>> {
    let bundle = NSString::from_str(bundle);
    let workspace: Object = unsafe { msg_send![class!(NSWorkspace), sharedWorkspace] };
    let urls: Object =
        unsafe { msg_send![&*workspace, URLsForApplicationsWithBundleIdentifier: &*bundle] };
    let count: usize = unsafe { msg_send![&*urls, count] };
    (0..count)
        .map(|index| {
            let url: Object = unsafe { msg_send![&*urls, objectAtIndex: index] };
            let path: Option<Retained<NSString>> = unsafe { msg_send![&*url, path] };
            path.map(|path| PathBuf::from(path.to_string()))
                .ok_or(Reason::ProbeFailed)
        })
        .collect()
}

pub(crate) fn target_icon(id: contracts::TargetId) -> Option<String> {
    let Probe::Installed(installations) =
        probe(id, Instant::now() + std::time::Duration::from_secs(1))
    else {
        return None;
    };
    let path = installations.into_iter().next()?.path;
    let path = NSString::from_str(path.to_string_lossy().as_ref());
    let image = NSWorkspace::sharedWorkspace().iconForFile(&path);
    let tiff = image.TIFFRepresentation()?;
    let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff)?;
    let properties = NSDictionary::new();
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &properties)
    }?;
    Some(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(png.to_vec())
    ))
}

fn inspect_app(path: &Path, app: &App, deadline: Instant) -> Result<Option<Installation>, Reason> {
    check_deadline(deadline)?;
    let Some(path) = existing_path(path.to_path_buf())? else {
        // A Launch Services record can outlive its application.
        return Ok(None);
    };
    let info = signing_info(&path, &requirement(app.bundle, app.team), deadline)?;
    let plist =
        dictionary_value(&info, unsafe { kSecCodeInfoPList }).ok_or(Reason::IdentityUnverified)?;
    let field = |key: &str| -> Option<String> {
        let key = NSString::from_str(key);
        let value: Option<Object> = unsafe { msg_send![&*plist, objectForKey: &*key] };
        let value = value?.downcast::<NSString>().ok()?;
        Some(value.to_string())
    };
    if !matches_distribution(
        app,
        field("CFBundleIdentifier").as_deref(),
        field("CFBundleName").as_deref(),
        field("CFBundleExecutable").as_deref(),
    ) {
        return Err(Reason::IdentityUnverified);
    }
    let version = field("CFBundleShortVersionString")
        .filter(|value| valid_app_version(value))
        .ok_or(Reason::IdentityUnverified)?;
    let installed = code_digest(&info)?;
    let capabilities = if version == app.evidence_version {
        app.capabilities
    } else {
        MESSAGE_UNVERIFIED
    };
    Ok(Some(Installation::new(
        path,
        version,
        &installed,
        capabilities,
    )))
}

fn matches_distribution(
    app: &App,
    bundle: Option<&str>,
    name: Option<&str>,
    executable: Option<&str>,
) -> bool {
    bundle == Some(app.bundle)
        && app
            .product
            .is_none_or(|(product, binary)| name == Some(product) && executable == Some(binary))
}

fn valid_app_version(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 80
        && version
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
}

fn requirement(id: &str, team: &str) -> String {
    format!("identifier \"{id}\" and anchor apple generic and certificate leaf[subject.OU] = \"{team}\"")
}

fn signing_info(path: &Path, requirement: &str, deadline: Instant) -> Result<Object, Reason> {
    check_deadline(deadline)?;
    let path = NSString::from_str(path.to_str().ok_or(Reason::ProbeFailed)?);
    let url: Object = unsafe { msg_send![class!(NSURL), fileURLWithPath: &*path] };
    let rule = NSString::from_str(requirement);
    let code = owned_object(|code| unsafe { SecStaticCodeCreateWithPath(&*url, 0, code) })?;
    let rule = owned_object(|req| unsafe { SecRequirementCreateWithString(&*rule, 0, req) })?;
    let status = unsafe { SecStaticCodeCheckValidity(&*code, SKIP_RESOURCES | NO_NETWORK, &*rule) };
    match status {
        0 => (),
        REQUIREMENT_FAILED | CODE_UNSIGNED | SIGNATURE_FAILED | INFO_MISMATCH => {
            return Err(Reason::IdentityUnverified)
        }
        _ => return Err(Reason::ProbeFailed),
    }
    check_deadline(deadline)?;
    owned_object(|info| unsafe { SecCodeCopySigningInformation(&*code, 0, info) })
}

fn dictionary_value(dictionary: &AnyObject, key: *const c_void) -> Option<Object> {
    unsafe { msg_send![dictionary, objectForKey: key.cast::<AnyObject>()] }
}

fn code_digest(info: &AnyObject) -> Result<Vec<u8>, Reason> {
    let digest =
        dictionary_value(info, unsafe { kSecCodeInfoUnique }).ok_or(Reason::IdentityUnverified)?;
    let size: usize = unsafe { msg_send![&*digest, length] };
    let bytes: *const u8 = unsafe { msg_send![&*digest, bytes] };
    if bytes.is_null() || !(1..=64).contains(&size) {
        return Err(Reason::IdentityUnverified);
    }
    Ok(unsafe { std::slice::from_raw_parts(bytes, size) }.to_vec())
}

fn owned_object(call: impl FnOnce(*mut *mut AnyObject) -> i32) -> Result<Object, Reason> {
    let mut value = ptr::null_mut();
    let status = call(&mut value);
    // The Security Create/Copy APIs return retained CF objects.
    let result = unsafe { Retained::from_raw(value) };
    if status == 0 {
        result.ok_or(Reason::ProbeFailed)
    } else {
        Err(Reason::ProbeFailed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires official Teams and Slack macOS release apps"]
    fn official_mac_message_clients_match_verified_capabilities() {
        use contracts::{
            ActionAvailability, ActionCapability, ShareAction, ShareErrorCode, TargetId,
        };

        for (fixture, product, id) in [
            ("QF_TEST_TEAMS_APP", &TEAMS, TargetId::Teams),
            ("QF_TEST_SLACK_APP", &SLACK, TargetId::Slack),
        ] {
            let path = PathBuf::from(std::env::var_os(fixture).unwrap());
            let info = plist::Value::from_file(path.join("Contents/Info.plist")).unwrap();
            let expected_version = info.as_dictionary().unwrap()["CFBundleShortVersionString"]
                .as_string()
                .unwrap();
            autoreleasepool(|_| {
                let deadline = Instant::now() + std::time::Duration::from_secs(1);
                let install = inspect_app(&path, product, deadline).unwrap().unwrap();
                assert_eq!(install.version, expected_version);
                let verified = id == TargetId::Teams && expected_version == TEAMS.evidence_version;
                assert_eq!(
                    install.capabilities,
                    if verified {
                        MESSAGE_FILE_ONLY
                    } else {
                        MESSAGE_UNVERIFIED
                    }
                );
                let found = Probe::Installed(vec![install]);
                let candidate = if id == TargetId::Teams {
                    file_handoff::candidate(Target::Teams, found)
                } else {
                    unavailable_candidate(id, found)
                };
                let adapter::Probe::Installed(candidate) = candidate else {
                    panic!("expected a detected installation");
                };
                assert_eq!(candidate.target.target_id, id);
                assert_eq!(
                    candidate.target.actions,
                    vec![ActionCapability {
                        action: ShareAction::MessageCompose,
                        support: if verified {
                            adapter::FILE_ONLY
                        } else {
                            ActionAvailability::Unavailable {
                                reason: ShareErrorCode::TargetUnverified,
                            }
                        },
                    }]
                );
            });
        }
    }

    #[test]
    fn signed_metadata_is_read_and_an_ad_hoc_bundle_cannot_claim_a_vendor_identity() {
        let temp = tempfile::tempdir().unwrap();
        let app = temp.path().join("Synthetic Lark.app");
        let contents = app.join("Contents");
        let executables = contents.join("MacOS");
        std::fs::create_dir_all(&executables).unwrap();
        std::fs::copy("/usr/bin/true", executables.join("Feishu")).unwrap();
        let info: plist::Dictionary = [
            ("CFBundleIdentifier", "com.electron.lark"),
            ("CFBundlePackageType", "APPL"),
            ("CFBundleExecutable", "Feishu"),
            ("CFBundleName", "Feishu"),
            ("CFBundleShortVersionString", "147.0.7727.149"),
        ]
        .into_iter()
        .map(|(key, value)| (key.to_owned(), plist::Value::String(value.to_owned())))
        .collect();
        plist::Value::Dictionary(info)
            .to_file_xml(contents.join("Info.plist"))
            .unwrap();
        let status = std::process::Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-"])
            .arg(&app)
            .output()
            .unwrap();
        assert!(status.status.success(), "synthetic bundle failed to sign");

        autoreleasepool(|_| {
            let deadline = Instant::now() + std::time::Duration::from_secs(5);
            let info = signing_info(&app, r#"identifier "com.electron.lark""#, deadline).unwrap();
            assert!(dictionary_value(&info, unsafe { kSecCodeInfoPList }).is_some());
            assert!(!code_digest(&info).unwrap().is_empty());
            assert!(matches!(
                inspect_app(&app, &FEISHU, deadline),
                Err(Reason::IdentityUnverified)
            ));
            std::fs::rename(&app, temp.path().join("Uninstalled.app")).unwrap();
            assert!(matches!(inspect_app(&app, &FEISHU, deadline), Ok(None)));
        });
    }

    #[test]
    #[ignore = "requires the vendor-signed DingTalk macOS release app"]
    fn official_dingtalk_application_is_discovery_only() {
        use contracts::{ActionAvailability, ActionCapability, ShareErrorCode, TargetId};

        let (fixture, product, id) = ("QF_TEST_DINGTALK_APP", &DINGTALK, TargetId::Dingtalk);
        let path = PathBuf::from(std::env::var_os(fixture).unwrap());
        let info = plist::Value::from_file(path.join("Contents/Info.plist")).unwrap();
        let expected_version = info.as_dictionary().unwrap()["CFBundleShortVersionString"]
            .as_string()
            .unwrap();
        autoreleasepool(|_| {
            let deadline = Instant::now() + std::time::Duration::from_secs(1);
            let install = inspect_app(&path, product, deadline).unwrap().unwrap();
            assert_eq!(install.version, expected_version);
            assert_eq!(install.capabilities, product.capabilities);

            let adapter::Probe::Installed(candidate) =
                unavailable_candidate(id, Probe::Installed(vec![install]))
            else {
                panic!("expected a detected installation");
            };
            assert_eq!(candidate.target.target_id, id);
            let actions: Vec<_> = id
                .actions()
                .iter()
                .map(|&action| ActionCapability {
                    action,
                    support: ActionAvailability::Unavailable {
                        reason: ShareErrorCode::TargetUnverified,
                    },
                })
                .collect();
            assert_eq!(candidate.target.actions, actions);
        });
    }

    #[test]
    fn teams_requires_the_signed_name_and_executable() {
        let matches =
            |name, executable| matches_distribution(&TEAMS, Some(TEAMS.bundle), name, executable);
        assert!(matches(Some("Microsoft Teams"), Some("MSTeams")));
        assert!(!matches(Some("Teams"), Some("MSTeams")));
        assert!(!matches(Some("Microsoft Teams"), Some("Other")));
        assert!(!matches(None, None));
    }

    #[test]
    fn feishu_requires_the_signed_product_metadata_in_addition_to_bundle_id() {
        assert!(matches_distribution(
            &FEISHU,
            Some("com.electron.lark"),
            Some("Feishu"),
            Some("Feishu")
        ));
        assert!(!matches_distribution(
            &FEISHU,
            Some("com.electron.lark"),
            Some("Lark"),
            Some("Lark")
        ));
        assert!(!matches_distribution(
            &FEISHU,
            Some("com.electron.lark"),
            Some("Feishu"),
            Some("Lark")
        ));
        assert!(!matches_distribution(
            &FEISHU,
            Some("com.electron.feishu"),
            Some("Feishu"),
            Some("Feishu")
        ));
    }
}
