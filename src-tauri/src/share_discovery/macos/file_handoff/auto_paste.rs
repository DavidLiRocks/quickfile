//! One bounded Feishu search transition. Only the verified client's own
//! Paste menu item can be pressed. Never query a conversation or post keys.
use super::*;
use objc2_foundation::NSNumber;
use std::{sync::Weak, thread};

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: &NSDictionary<NSString, NSNumber>) -> u8;
    static kAXTrustedCheckOptionPrompt: *const NSString;
    fn AXUIElementCreateApplication(pid: libc::pid_t) -> *mut AnyObject;
    fn AXUIElementSetMessagingTimeout(element: &AnyObject, seconds: f32) -> i32;
    fn AXUIElementCopyAttributeValue(
        element: &AnyObject,
        key: &NSString,
        value: *mut *mut AnyObject,
    ) -> i32;
    fn AXUIElementPerformAction(element: &AnyObject, action: &NSString) -> i32;
    fn AXUIElementGetTypeID() -> usize;
    fn CFGetTypeID(value: &AnyObject) -> usize;
    fn CFEqual(left: &AnyObject, right: &AnyObject) -> u8;
}

pub(super) fn trusted() -> bool {
    // SAFETY: This query never prompts or changes permissions.
    unsafe { AXIsProcessTrusted() != 0 }
}

pub(super) fn request_access() {
    // SAFETY: The constant is an immortal CFString. NSDictionary and
    // NSNumber bridge to CFDictionary and CFBoolean for this system prompt.
    unsafe {
        let options = NSDictionary::from_slices(
            &[&*kAXTrustedCheckOptionPrompt],
            &[&*NSNumber::numberWithBool(true)],
        );
        AXIsProcessTrustedWithOptions(&options);
    }
}

// Keep all synchronous AX calls on the worker. Create/Copy results are owned
// CF objects. Check their types before passing them back to Accessibility.
struct Element(Object);

impl Element {
    fn checked(value: Object) -> Option<Self> {
        // SAFETY: Only CF objects returned by Accessibility reach this method.
        unsafe {
            if CFGetTypeID(&value) != AXUIElementGetTypeID()
                || AXUIElementSetMessagingTimeout(&value, 0.1) != 0
            {
                return None;
            }
        }
        Some(Self(value))
    }

    fn application(pid: libc::pid_t) -> Option<Self> {
        if pid <= 0 {
            return None;
        }
        // SAFETY: Create returns an owned reference for this PID.
        Self::checked(unsafe { Retained::from_raw(AXUIElementCreateApplication(pid)) }?)
    }

    fn attribute(&self, name: &str) -> Option<Object> {
        let key = NSString::from_str(name);
        // SAFETY: Self wraps a checked AX element. The output receives a
        // retained object on success, following the Copy rule.
        owned_object(|out| unsafe { AXUIElementCopyAttributeValue(&self.0, &key, out) }).ok()
    }

    fn element(&self, name: &str) -> Option<Self> {
        Self::checked(self.attribute(name)?)
    }

    fn matches(&self, key: &str, expected: &str) -> bool {
        self.attribute(key)
            .and_then(|v| v.downcast::<NSString>().ok())
            .is_some_and(|s| s.to_string() == expected)
    }

    fn has_class(&self, class: &str) -> bool {
        self.attribute("AXDOMClassList")
            .and_then(|v| v.downcast::<NSArray>().ok())
            .is_some_and(|list| list.containsObject(&NSString::from_str(class)))
    }

    fn children(&self) -> impl Iterator<Item = Self> {
        self.attribute("AXChildren")
            .and_then(|v| v.downcast::<NSArray>().ok())
            .into_iter()
            .flat_map(|children| children.into_iter().take(64))
            .filter_map(Self::checked)
    }

    fn paste_item(&self) -> Option<Self> {
        // The Edit command has a locale-independent identifier. Never use
        // a title match, a menu index, or a global keyboard event.
        for menu in self.element("AXMenuBar")?.children() {
            if let Some(submenu) = menu.children().next() {
                if let Some(item) = submenu.children().find(|item| {
                    item.matches("AXIdentifier", "paste:") && item.matches("AXRole", "AXMenuItem")
                }) {
                    return Some(item);
                }
            }
        }
        None
    }

    fn same(&self, other: &Self) -> bool {
        // SAFETY: Both are live AX references, even if the represented view closed.
        unsafe { CFEqual(&self.0, &other.0) != 0 }
    }

    // The user may have left focus on a message control instead of the
    // composer. Only inspect ancestor classes, never a message's value.
    fn chat_container(&self) -> Option<Self> {
        let mut node = self.element("AXParent")?;
        for _ in 0..28 {
            if node.has_class("chatContainer") {
                return Some(node);
            }
            node = node.element("AXParent")?;
        }
        None
    }

    fn focus(&self) -> Option<(Self, Focus)> {
        let field = self.element("AXFocusedUIElement")?;
        let window = field.element("AXWindow")?;
        let kind =
            if !field.matches("AXRole", "AXTextArea") || !field.has_class("editor-kit-container") {
                Focus::Other
            } else if window.matches("AXSubrole", "AXDialog")
                && field.element("AXParent")?.has_class("search-editor-focus")
            {
                Focus::Search
            } else if window.matches("AXSubrole", "AXStandardWindow")
                && field
                    .element("AXParent")?
                    .element("AXParent")?
                    .has_class("lark__editor--chat")
            {
                Focus::Chat
            } else {
                Focus::Other
            };
        Some((field, kind))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Focus {
    Search,
    Chat,
    Other,
}

#[derive(Debug, PartialEq, Eq)]
enum Step {
    Waiting,
    Searching,
    CheckEditor,
    Stop,
}

impl Step {
    fn next(&self, focus: Focus, changed: bool) -> Self {
        match (self, focus) {
            (Self::Waiting, Focus::Search) => Self::Searching,
            (Self::Waiting, _) => Self::Waiting,
            (Self::Searching, Focus::Search) => Self::Searching,
            (Self::Searching, Focus::Chat) if changed => Self::CheckEditor,
            _ => Self::Stop,
        }
    }
}

pub(super) fn run(client: &NSRunningApplication, generation: isize, session: Weak<()>) -> bool {
    let live = || {
        session.upgrade().is_some()
            && !client.isTerminated()
            && client.isActive()
            && NSPasteboard::generalPasteboard().changeCount() == generation
    };
    let start = Instant::now();
    while !client.isActive() && start.elapsed() < Duration::from_millis(500) {
        thread::sleep(Duration::from_millis(25));
    }
    if !live() {
        return false;
    }
    let ax = Element::application(client.processIdentifier());
    let initial = ax.as_ref().and_then(|ax| {
        let (field, kind) = ax.focus()?;
        let window = field.element("AXWindow")?;
        if !window.matches("AXSubrole", "AXStandardWindow") {
            return None;
        }
        // Escape restores the previous chat. Compare editors when possible,
        // otherwise require the whole chat container to have changed.
        let old = if kind == Focus::Chat {
            field
        } else {
            field.chat_container()?
        };
        Some((old, kind, window))
    });
    let Some(bundle) = client.bundleURL().filter(|_| live()) else {
        return false;
    };
    open_feishu_search(&bundle);
    let (Some(ax), Some((old, kind, window))) = (ax, initial) else {
        return false;
    };
    let mut step = Step::Waiting;
    while live() && start.elapsed() < Duration::from_secs(45) {
        thread::sleep(Duration::from_millis(120));
        let Some((field, focus)) = ax.focus() else {
            return false;
        };
        let changed = focus == Focus::Chat
            && if kind == Focus::Chat {
                !old.same(&field)
            } else {
                field.chat_container().is_some_and(|chat| !old.same(&chat))
            };
        step = step.next(focus, changed);
        match step {
            Step::Waiting if start.elapsed() > Duration::from_secs(3) => return false,
            Step::Waiting | Step::Searching => continue,
            Step::Stop => return false,
            Step::CheckEditor => {
                let Some(item) = ax.paste_item() else {
                    return false;
                };
                let enabled = item
                    .attribute("AXEnabled")
                    .and_then(|v| v.downcast::<NSNumber>().ok())
                    .is_some_and(|enabled| enabled.boolValue());
                let same_window = field.element("AXWindow").is_some_and(|w| w.same(&window));
                let length = field
                    .attribute("AXNumberOfCharacters")
                    .and_then(|v| v.downcast::<NSNumber>().ok())
                    .map(|n| n.integerValue());
                // Menu traversal can take several IPC calls. Recheck the
                // destination immediately before pressing Paste.
                let same_editor = ax
                    .element("AXFocusedUIElement")
                    .is_some_and(|current| field.same(&current));
                if !can_paste(same_editor, same_window, length, enabled)
                    || !trusted()
                    || !live()
                    || start.elapsed() >= Duration::from_secs(45)
                {
                    return false;
                }
                // SAFETY: The item came from the same application's menu bar.
                // Do not retry, synthesize Return or infer that anything was sent.
                return unsafe {
                    AXUIElementPerformAction(&item.0, &NSString::from_str("AXPress")) == 0
                };
            }
        }
    }
    false
}

fn can_paste(
    same_editor: bool,
    same_window: bool,
    length: Option<isize>,
    paste_enabled: bool,
) -> bool {
    same_editor && same_window && length == Some(0) && paste_enabled
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_search_then_a_different_chat_and_allows_only_one_attempt() {
        assert_eq!(Step::Waiting.next(Focus::Chat, true), Step::Waiting);
        let step = Step::Waiting.next(Focus::Search, false);
        assert_eq!(step.next(Focus::Search, true), Step::Searching);
        let confirmed = step.next(Focus::Chat, true);
        assert_eq!(confirmed, Step::CheckEditor);
        assert_eq!(confirmed.next(Focus::Chat, true), Step::Stop);
    }

    #[test]
    fn cancellation_and_non_chat_focus_cannot_arm_a_later_paste() {
        for focus in [Focus::Chat, Focus::Other] {
            let cancelled = Step::Searching.next(focus, false);
            assert_eq!(cancelled, Step::Stop);
            assert_eq!(cancelled.next(Focus::Chat, true), Step::Stop);
        }
    }

    #[test]
    fn rejects_unstable_focus_drafts_and_disabled_commands() {
        assert!(can_paste(true, true, Some(0), true));
        assert!(!can_paste(false, true, Some(0), true));
        assert!(!can_paste(true, false, Some(0), true));
        assert!(!can_paste(true, true, None, true));
        assert!(!can_paste(true, true, Some(1), true));
        assert!(!can_paste(true, true, Some(0), false));
    }
}
