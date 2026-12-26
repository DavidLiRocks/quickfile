//! Native text reads the exact frontend JSON catalogs. No separately translated Rust strings.
use serde_json::Value;
use std::{collections::{HashMap, HashSet}, sync::OnceLock};
pub const LOCALES: [&str; 14] = ["en","zh-Hans","zh-Hant","ja","ko","de","fr","es","pt-BR","it","ru","ar","hi","id"];
pub const NATIVE_KEYS: [&str; 44] = ["update.check","share.feishuDragHint","share.teamsDragHint","common.close",
    "menu.view","menu.showSidebar","menu.showOutline",
    "toolbar.fullscreen","toolbar.exitFullscreen",
    "menu.find","menu.findReplace",
    "menu.settings","menu.file","menu.edit","menu.window","menu.open","menu.quit","menu.about","menu.hide",
    "menu.hideOthers","menu.pin","menu.openRecentGenerated",
    "common.save","common.reload","common.undo","common.redo","common.retry","picker.open","picker.reselect",
    "migration.title","migration.quit","migration.newSession","migration.legacyRunning","migration.permission","migration.diskFull",
    "migration.version","migration.sourceChanged","migration.stageChanged","migration.targetChanged","migration.busy","migration.corrupt",
    "migration.notReady","migration.startNewHint","migration.preserved"];
const SOURCES: [&str; 14] = [
    include_str!("../../../src/i18n/messages/en.json"), include_str!("../../../src/i18n/messages/zh-Hans.json"),
    include_str!("../../../src/i18n/messages/zh-Hant.json"), include_str!("../../../src/i18n/messages/ja.json"),
    include_str!("../../../src/i18n/messages/ko.json"), include_str!("../../../src/i18n/messages/de.json"),
    include_str!("../../../src/i18n/messages/fr.json"), include_str!("../../../src/i18n/messages/es.json"),
    include_str!("../../../src/i18n/messages/pt-BR.json"), include_str!("../../../src/i18n/messages/it.json"),
    include_str!("../../../src/i18n/messages/ru.json"), include_str!("../../../src/i18n/messages/ar.json"),
    include_str!("../../../src/i18n/messages/hi.json"), include_str!("../../../src/i18n/messages/id.json"),
];
fn catalogs() -> &'static [Value; 14] {
    static DATA: OnceLock<[Value;14]> = OnceLock::new();
    DATA.get_or_init(|| SOURCES.map(|s| serde_json::from_str(s).expect("validated bundled message catalog")))
}
/// Native startup supplies NSLocale.preferredLanguages, before the webview/settings are ready.
/// Supported base-language, Chinese script/region, pt and ordered fallback match the TS resolver.
pub fn resolve_locale(preferences: &[String]) -> &'static str {
    for tag in preferences { if let Some(locale) = match_locale(tag) { return locale; } } "en"
}
fn match_locale(tag: &str) -> Option<&'static str> {
    let parts: Vec<_> = tag.split('-').collect();
    let alpha = |p: &str| p.bytes().all(|c| c.is_ascii_alphabetic());
    let alnum = |p: &str| p.bytes().all(|c| c.is_ascii_alphanumeric());
    let first = *parts.first()?;
    if !(2..=8).contains(&first.len()) || first.len()==4 || !alpha(first) { return None; }
    let mut i=1; let mut script=""; let mut region="";
    if parts.get(i).is_some_and(|p| p.len()==4 && alpha(p)) {script=parts[i];i+=1;}
    if parts.get(i).is_some_and(|p| (p.len()==2 && alpha(p)) || (p.len()==3 && p.bytes().all(|c|c.is_ascii_digit()))) {region=parts[i];i+=1;}
    let mut seen=HashSet::new();
    while parts.get(i).is_some_and(|p| ((5..=8).contains(&p.len()) || (p.len()==4 && p.as_bytes()[0].is_ascii_digit())) && alnum(p)) {
        if !seen.insert(parts[i].to_ascii_lowercase()) { return None; } i+=1;
    }
    seen.clear();
    while i<parts.len() {
        let singleton=parts[i]; if singleton.len()!=1 || !alnum(singleton) || !seen.insert(singleton.to_ascii_lowercase()) { return None; }
        i+=1; let start=i;
        if singleton.eq_ignore_ascii_case("x") {
            if i==parts.len() || parts[i..].iter().any(|p|p.is_empty() || p.len()>8 || !alnum(p)) { return None; }
            break;
        }
        while parts.get(i).is_some_and(|p|(2..=8).contains(&p.len()) && alnum(p)) {i+=1;}
        if start==i {return None;}
    }
    let original=first.to_ascii_lowercase();
    static ALIASES: OnceLock<HashMap<String,String>> = OnceLock::new();
    let aliases=ALIASES.get_or_init(||serde_json::from_str(include_str!("../../../src/i18n/locale-aliases.json")).expect("validated locale aliases"));
    let language=aliases.get(&original).map(String::as_str).unwrap_or(original.as_str());
    match language {
        "zh" => Some(if script.eq_ignore_ascii_case("Hant") {"zh-Hant"} else if script.eq_ignore_ascii_case("Hans") {"zh-Hans"}
            else if ["TW","HK","MO"].iter().any(|r|region.eq_ignore_ascii_case(r)) {"zh-Hant"} else {"zh-Hans"}),
        "pt" => Some("pt-BR"), "in" => Some("id"),
        _ => LOCALES.iter().copied().find(|v|*v==language),
    }
}
/// Plain text interpolation only. A diagnostic code stays untranslated in an isolated parameter.
/// Missing keys fall back to English with a development-visible diagnostic.
pub fn message(locale: &str, key: &str, params: &[(&str, &str)]) -> String {
    let index=LOCALES.iter().position(|v|*v==locale).unwrap_or(0);
    let base=catalogs()[0].get(key).and_then(Value::as_str);
    let template=catalogs()[index].get(key).and_then(Value::as_str).or_else(|| { eprintln!("QuickFile I18N_MISSING {locale} {key}"); base });
    let generic=||catalogs()[index]["common.failed"].as_str().unwrap().to_string();
    let Some(template)=template else {return generic();};
    let mut values=HashMap::new();
    for (key,value) in params { if values.insert(*key,*value).is_some() { return generic(); } }
    let mut result=String::new(); let mut rest=template; let mut used=HashSet::new();
    while let Some(start)=rest.find('{') {
        result.push_str(&rest[..start]); let Some(end)=rest[start+1..].find('}') else {return generic();};
        let name=&rest[start+1..start+1+end]; let Some(data)=values.get(name) else {eprintln!("QuickFile I18N_PARAMETERS {locale} {key}");return generic();};
        used.insert(name); result.push('\u{2068}'); result.push_str(data); result.push('\u{2069}'); rest=&rest[start+end+2..];
    }
    if used.len()!=values.len() {eprintln!("QuickFile I18N_PARAMETERS {locale} {key}");return generic();}
    result.push_str(rest); result
}
pub fn native_menu_message(locale: &str, key: &str, app_name: &str) -> String {
    debug_assert!(NATIVE_KEYS.contains(&key));
    if matches!(key, "menu.about" | "menu.hide" | "menu.quit") {
        message(locale, key, &[("appName", app_name)])
    } else {
        message(locale, key, &[])
    }
}
#[cfg(test)] mod tests {
    use super::*;
    #[test]
    fn application_menu_uses_the_supplied_product_name() {
        let name = "ExampleReader";
        for (key, verb) in [("menu.about", "About"), ("menu.hide", "Hide"), ("menu.quit", "Quit")] {
            for locale in LOCALES {
                let label = native_menu_message(locale, key, name);
                assert_eq!(label.matches(name).count(), 1, "{locale} {key}: {label}");
                if locale == "en" {
                    assert_eq!(label, format!("{verb} \u{2068}{name}\u{2069}"));
                }
            }
        }
    }
    #[test] fn native_subset_comes_from_every_shared_catalog() {
        for locale in LOCALES { for key in NATIVE_KEYS { assert!(catalogs()[LOCALES.iter().position(|v|*v==locale).unwrap()][key].is_string(),"{locale} {key}"); } }
        assert_eq!(message("de","menu.settings",&[]),"Einstellungen…");
        assert!(message("ar","migration.preserved",&[("reason","R"),("action","A"),("code","X")]).contains("\u{2068}X\u{2069}"));
        assert!(!message("ar","missing.key",&[]).contains("missing.key"));
    }
    #[test] fn ordered_bcp47_rules() {
        for (tags,want) in [(vec!["xx-ZZ","ja-JP"],"ja"),(vec!["zh-Hant-CN"],"zh-Hant"),(vec!["zh-Hans-TW"],"zh-Hans"),
            (vec!["zh-HK"],"zh-Hant"),(vec!["zh"],"zh-Hans"),(vec!["pt-PT"],"pt-BR"),(vec!["ar-EG"],"ar"),
            (vec!["en_US","id-ID"],"id"),(vec!["zh-foo","de"],"de"),(vec!["in-ID"],"id"),(vec!["xx"],"en")] {
            assert_eq!(resolve_locale(&tags.iter().map(|s|s.to_string()).collect::<Vec<_>>()),want);
        }
    }
    #[test] fn same_ordered_alias_fixture_as_typescript() {
        let cases: Value=serde_json::from_str(include_str!("../../../tests/m03-4/locale-cases.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let preferences=case["preferences"].as_array().unwrap().iter().map(|v|v.as_str().unwrap().to_string()).collect::<Vec<_>>();
            assert_eq!(resolve_locale(&preferences),case["locale"].as_str().unwrap(),"{preferences:?}");
        }
    }
}
