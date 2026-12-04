#[cfg(test)]
mod production {
    use cap_std::fs::Dir;
    use percent_encoding::percent_decode_str;
    use std::path::{Path, PathBuf};
    include!(concat!(env!("CARGO_MANIFEST_DIR"), "/resource-paths.rs"));
}
#[test]
fn schemes_encodings_and_root_relative_paths() {
    for reference in ["/outside", "file:///outside", "https://remote.invalid/a", "\\\\server\\file", "%252e%252e%252foutside", "%00", "a%3Ab"] {
        assert!(production::relative_path(reference).is_err(), "{reference}");
    }
    let root = std::env::temp_dir().join(format!("quickfile-native-policy-{}", std::process::id()));
    std::fs::create_dir_all(root.join("root/css")).unwrap();
    std::fs::write(root.join("root/image.png"), b"fixture-only").unwrap();
    std::fs::write(root.join("outside.txt"), b"must-not-read").unwrap();
    let dir = cap_std::fs::Dir::open_ambient_dir(root.join("root"), cap_std::ambient_authority()).unwrap();
    let allowed = production::relative_path("css/../image.png?v=1#part").unwrap();
    assert_eq!(production::passive_path(&dir, &allowed).unwrap(), std::path::PathBuf::from("image.png"));
    for reference in ["../outside.txt", "%2e%2e%2foutside.txt", "css/../../outside.txt"] {
        let path = production::relative_path(reference).unwrap();
        assert_eq!(production::passive_path(&dir, &path).unwrap_err(), "RESOURCE_OUTSIDE_ROOT");
    }
    #[cfg(unix)] {
        use std::os::unix::fs::symlink;
        symlink("../image.png", root.join("root/css/inside.png")).unwrap();
        symlink("../../outside.txt", root.join("root/css/escape.png")).unwrap();
        symlink(root.join("outside.txt"), root.join("root/absolute.png")).unwrap();
        symlink("loop.png", root.join("root/loop.png")).unwrap();
        assert_eq!(production::passive_path(&dir, std::path::Path::new("css/inside.png")).unwrap(), std::path::PathBuf::from("image.png"));
        for path in ["css/escape.png", "absolute.png", "loop.png"] {
            assert_eq!(production::passive_path(&dir, std::path::Path::new(path)).unwrap_err(), "RESOURCE_OUTSIDE_ROOT");
        }
    }
    drop(dir); std::fs::remove_dir_all(root).unwrap();
}
