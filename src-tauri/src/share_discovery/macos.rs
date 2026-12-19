pub(crate) mod file_handoff;
pub(crate) mod pi;
pub(crate) mod wechat;

use super::*;
use objc2::{
    class, msg_send,
    rc::{autoreleasepool, Retained},
    runtime::AnyObject,
    AnyThread,
};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSWorkspace};
use objc2_foundation::{NSDictionary, NSString};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::{ffi::c_void, os::unix::fs::PermissionsExt, path::Path, ptr};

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
    capabilities: Capabilities,
}

const MESSAGE_FILE_ONLY: Capabilities = Capabilities::Message {
    compose: Capability::FileSharing,
};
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
const MESSAGE_UNVERIFIED: Capabilities = Capabilities::Message {
    compose: Capability::Unverified,
};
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
const CODEX: App = App {
    bundle: "com.openai.codex",
    team: "2DC432GLL2",
    product: None,
    evidence_version: "26.1201.41126",
    capabilities: Capabilities::Agent {
        draft: Capability::Unverified,
        project: Capability::ProjectLocationProbed,
        run: Capability::Unverified,
    },
};

const DINGTALK: App = App {
    bundle: "com.alibaba.DingTalkMac",
    team: "XN6U3EV979",
    product: None,
    evidence_version: "9.0.15",
    capabilities: MESSAGE_UNVERIFIED,
};

const WORKBUDDY: App = App {
    bundle: "com.tencent.workbuddy.mac",
    team: "FN2V63AD2J",
    product: None,
    evidence_version: "5.12.3",
    capabilities: AGENT_UNVERIFIED,
};

pub(super) struct Mac;

impl Platform for Mac {
    fn candidates(&self, target: Target, deadline: Instant) -> Result<Observations, Reason> {
        autoreleasepool(|_| {
            if target == Target::ClaudeCode {
                return Ok(claude_candidates(deadline));
            }
            let app = match target {
                Target::Feishu => &FEISHU,
                Target::Wechat => &WECHAT,
                Target::Teams => &TEAMS,
                Target::Slack => &SLACK,
                Target::Codex => &CODEX,
                Target::Dingtalk => &DINGTALK,
                Target::Workbuddy => &WORKBUDDY,
                Target::Pi => return Ok(vec![pi::installation(deadline)]),
                _ => return Err(Reason::IdentityUnverified),
            };
            let mut observations: Vec<_> = app_paths(app.bundle)
                .into_iter()
                .map(|path| path.and_then(|path| inspect_app(&path, app, deadline)))
                .collect();
            if target == Target::Codex {
                observations.push(inspect_npm_codex(deadline));
            }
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
    let target = match id {
        contracts::TargetId::Feishu => Target::Feishu,
        contracts::TargetId::Wechat => Target::Wechat,
        contracts::TargetId::Dingtalk => Target::Dingtalk,
        contracts::TargetId::Teams => Target::Teams,
        contracts::TargetId::Slack => Target::Slack,
        contracts::TargetId::ClaudeCode => Target::ClaudeCode,
        contracts::TargetId::Codex => Target::Codex,
        contracts::TargetId::Workbuddy => Target::Workbuddy,
        contracts::TargetId::Pi => Target::Pi,
    };
    let Probe::Installed(installations) =
        probe(target, Instant::now() + std::time::Duration::from_secs(1))
    else {
        return None;
    };
    let route = (id == contracts::TargetId::ClaudeCode).then_some(Route::Cli);
    let path = installations
        .into_iter()
        .find(|installation| route.is_none_or(|route| installation.route == route))?
        .path;
    let path = NSString::from_str(path.to_string_lossy().as_ref());
    let image = NSWorkspace::sharedWorkspace().iconForFile(&path);
    let tiff = image.TIFFRepresentation()?;
    let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff)?;
    let properties = NSDictionary::new();
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &properties)
    }?;
    Some(format!("data:image/png;base64,{}", STANDARD.encode(png.to_vec())))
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
    } else if matches!(app.capabilities, Capabilities::Message { .. }) {
        Capabilities::Message {
            compose: Capability::Unverified,
        }
    } else {
        AGENT_UNVERIFIED
    };
    Ok(Some(Installation::new(
        Route::Desktop,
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

fn inspect_npm_codex(deadline: Instant) -> Result<Option<Installation>, Reason> {
    // The npm shell/Node entrypoint is never run. This is the arm64 vendor
    // binary from the package layout observed by the #79 probe.
    let package = Path::new(
        "/opt/homebrew/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64",
    );
    check_deadline(deadline)?;
    let Some(binary) = existing_path(package.join("vendor/aarch64-apple-darwin/bin/codex"))? else {
        return Ok(None);
    };
    let meta = binary.metadata().map_err(|_| Reason::ProbeFailed)?;
    if !meta.is_file() || meta.permissions().mode() & 0o111 == 0 {
        return Err(Reason::IdentityUnverified);
    }
    let manifest =
        std::fs::File::open(package.join("package.json")).map_err(|_| Reason::ProbeFailed)?;
    let manifest: serde_json::Value =
        serde_json::from_reader(std::io::Read::take(manifest, 64 * 1024))
            .map_err(|_| Reason::ProbeFailed)?;
    let version = manifest["version"]
        .as_str()
        .and_then(|version| version.strip_suffix("-darwin-arm64"))
        .filter(|version| valid_version(version))
        .ok_or(Reason::IdentityUnverified)?;
    if manifest["name"] != "@openai/codex" {
        return Err(Reason::IdentityUnverified);
    }
    let info = signing_info(&binary, &requirement("codex", CODEX.team), deadline)?;
    let installed = code_digest(&info)?;
    // Package metadata and the code signature are discovery
    // information. An adapter still has to verify the actual protocol version.
    let capabilities = Capabilities::Agent {
        draft: Capability::Unverified,
        project: Capability::Unverified,
        run: if version == "0.172.0" {
            Capability::RunProtocolProbed
        } else {
            Capability::Unverified
        },
    };
    Ok(Some(Installation::new(
        Route::Cli,
        binary,
        version.to_owned(),
        &installed,
        capabilities,
    )))
}

// CodeDirectory hash of the verified, signed arm64 2.1.337 CLI. A path or an
// editable npm manifest alone does not attest its event protocol version.
const CLAUDE_2_1_337_CDHASH: [u8; 20] = [
    0x8d, 0x57, 0xb3, 0x33, 0xeb, 0x13, 0x4e, 0xae, 0xb2, 0x05, 0x35, 0x0d, 0x5e, 0x9b, 0xdf, 0x77,
    0x2e, 0x7c, 0x40, 0xc2,
];

fn claude_candidates(deadline: Instant) -> Observations {
    let paths = std::env::home_dir()
        .map(|home| home.join(".local/bin/claude"))
        .into_iter()
        .chain([
            PathBuf::from("/opt/homebrew/bin/claude"),
            PathBuf::from("/usr/local/bin/claude"),
        ]);
    let mut checked = std::collections::HashSet::new();
    paths
        .map(|path| {
            check_deadline(deadline)?;
            let Some(binary) = existing_path(path)? else {
                return Ok(None);
            };
            if !checked.insert(binary.clone()) {
                return Ok(None);
            }
            inspect_claude(binary, deadline).map(Some)
        })
        .collect()
}

fn inspect_claude(binary: PathBuf, deadline: Instant) -> Result<Installation, Reason> {
    let meta = binary.metadata().map_err(|_| Reason::ProbeFailed)?;
    if !meta.is_file() || meta.permissions().mode() & 0o111 == 0 {
        return Err(Reason::IdentityUnverified);
    }
    let info = signing_info(
        &binary,
        &requirement("com.anthropic.claude-code", "Q6L2SF6YDW"),
        deadline,
    )?;
    let digest = code_digest(&info)?;
    let (version, capabilities) = if digest == CLAUDE_2_1_337_CDHASH {
        (
            crate::share_agent_run::VERIFIED_CLAUDE_VERSION,
            Capabilities::Agent {
                draft: Capability::Unverified,
                project: Capability::Unverified,
                run: Capability::RunProtocolProbed,
            },
        )
    } else {
        ("unknown", AGENT_UNVERIFIED)
    };
    Ok(Installation::new(
        Route::Cli,
        binary,
        version.into(),
        &digest,
        capabilities,
    ))
}

fn valid_version(version: &str) -> bool {
    version.len() <= 80 && semver::Version::parse(version).is_ok()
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
    fn missing_or_unrelated_executables_do_not_enable_claude() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("claude");
        autoreleasepool(|_| {
            let deadline = Instant::now() + std::time::Duration::from_secs(2);
            assert_eq!(existing_path(path.clone()), Ok(None));
            std::os::unix::fs::symlink("/usr/bin/true", &path).unwrap();
            assert_eq!(
                inspect_claude(path.canonicalize().unwrap(), deadline),
                Err(Reason::IdentityUnverified)
            );
        });
    }

    #[test]
    #[ignore = "requires the vendor-signed Claude Code 2.1.337 executable"]
    fn verified_claude_binary_enables_only_background_execution() {
        let binary = PathBuf::from(std::env::var_os("QF_TEST_CLAUDE_BIN").unwrap());
        autoreleasepool(|_| {
            let install = inspect_claude(
                binary.canonicalize().unwrap(),
                Instant::now() + std::time::Duration::from_secs(1),
            )
            .unwrap();
            assert_eq!(
                install.version,
                crate::share_agent_run::VERIFIED_CLAUDE_VERSION
            );
            assert!(matches!(
                install.capabilities,
                Capabilities::Agent {
                    draft: Capability::Unverified,
                    project: Capability::Unverified,
                    run: Capability::RunProtocolProbed,
                }
            ));
        });
    }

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
                assert_eq!(install.route, Route::Desktop);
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
    #[ignore = "requires the vendor-signed DingTalk and WorkBuddy macOS release apps"]
    fn official_dingtalk_and_workbuddy_applications_are_discovery_only() {
        use contracts::{ActionAvailability, ActionCapability, ShareErrorCode, TargetId};

        for (fixture, product, id) in [
            ("QF_TEST_DINGTALK_APP", &DINGTALK, TargetId::Dingtalk),
            ("QF_TEST_WORKBUDDY_APP", &WORKBUDDY, TargetId::Workbuddy),
        ] {
            let path = PathBuf::from(std::env::var_os(fixture).unwrap());
            let info = plist::Value::from_file(path.join("Contents/Info.plist")).unwrap();
            let expected_version = info.as_dictionary().unwrap()["CFBundleShortVersionString"]
                .as_string()
                .unwrap();
            autoreleasepool(|_| {
                let deadline = Instant::now() + std::time::Duration::from_secs(1);
                let install = inspect_app(&path, product, deadline).unwrap().unwrap();
                assert_eq!(install.route, Route::Desktop);
                assert_eq!(install.version, expected_version);
                assert_eq!(install.capabilities, product.capabilities);

                let adapter::Probe::Installed(candidate) =
                    unavailable_candidate(id, Probe::Installed(vec![install]))
                else {
                    panic!("expected a detected installation");
                };
                assert_eq!(candidate.target.target_id, id);
                assert!(!candidate.target.project_draft);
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
