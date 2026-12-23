//! One bounded Feishu search transition. Only the verified client's own
//! Paste menu item can be pressed. Never query a conversation or post keys.
mod confirmation;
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
    fn AXValueGetTypeID() -> usize;
    fn AXValueGetValue(value: &AnyObject, kind: u32, out: *mut std::ffi::c_void) -> u8;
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

    fn is_chat_editor(&self) -> bool {
        self.matches("AXRole", "AXTextArea")
            && self.has_class("editor-kit-container")
            && self
                .element("AXParent")
                .and_then(|parent| parent.element("AXParent"))
                .is_some_and(|chat| chat.has_class("lark__editor--chat"))
    }

    fn caret_at_start(&self) -> bool {
        let Some(selection) = self.attribute("AXSelectedTextRange") else {
            return false;
        };
        // SAFETY: kAXValueTypeCFRange writes a location and a length, both
        // CFIndex. Requesting the range never fetches any selected text.
        let mut range = [-1isize; 2];
        unsafe {
            CFGetTypeID(&selection) == AXValueGetTypeID()
                && AXValueGetValue(&selection, 4, range.as_mut_ptr().cast()) != 0
                && range == [0, 0]
        }
    }

    // The verified client exposes its placeholder as four static labels,
    // which Chromium includes in AXNumberOfCharacters. Only accept that
    // specific layout with an empty selection and disabled send control.
    // The control is a sibling of the editor wrapper. Never press it.
    fn placeholder_only(&self) -> bool {
        if !self.caret_at_start() {
            return false;
        }
        let groups = self.children().collect::<Vec<_>>();
        let [group] = groups.as_slice() else {
            return false;
        };
        let labels = group.children().collect::<Vec<_>>();
        if !group.matches("AXRole", "AXGroup")
            || labels.len() != 4
            || !labels
                .iter()
                .all(|label| label.matches("AXRole", "AXStaticText"))
        {
            return false;
        }
        let Some(chat) = self.element("AXParent").and_then(|p| p.element("AXParent")) else {
            return false;
        };
        let mut buttons = chat.children().filter(|button| {
            button.matches("AXRole", "AXButton") && button.has_class("send-button-container")
        });
        buttons
            .next()
            .is_some_and(|b| b.has_class("send-button-container--disable"))
            && buttons.next().is_none()
    }

    // After switching apps Feishu often focuses the web area or a sidebar,
    // not the composer. Locate the old editor before opening search. Walk
    // layout containers from the end (the editor follows the message list).
    // Only use this scan for comparison, never as a paste destination.
    fn previous_editor(&self) -> Option<(Self, Self)> {
        let window = self.element("AXFocusedWindow")?;
        if !window.matches("AXSubrole", "AXStandardWindow") {
            return None;
        }
        if let Some(field) = self.element("AXFocusedUIElement") {
            if field.is_chat_editor() && field.element("AXWindow")?.same(&window) {
                return Some((field, window));
            }
        }
        let start = Instant::now();
        let mut stack = vec![(window.children().collect::<Vec<_>>(), 1)];
        for _ in 0..512 {
            if start.elapsed() >= Duration::from_millis(500) {
                break;
            }
            let (siblings, depth) = stack.last_mut()?;
            let Some(node) = siblings.pop() else {
                stack.pop();
                continue;
            };
            let role = node.attribute("AXRole")?.downcast::<NSString>().ok()?;
            match role.to_string().as_str() {
                "AXTextArea" if node.is_chat_editor() => {
                    return node
                        .element("AXWindow")?
                        .same(&window)
                        .then_some((node, window));
                }
                "AXGroup" | "AXScrollArea" | "AXWebArea" if *depth < 30 => {
                    let next = *depth + 1;
                    stack.push((node.children().collect(), next));
                }
                _ => {}
            }
        }
        None
    }

    fn focus(&self) -> Option<(Self, Focus)> {
        let field = self.element("AXFocusedUIElement")?;
        let window = field.element("AXWindow")?;
        let kind = if window.matches("AXSubrole", "AXDialog")
            && field.matches("AXRole", "AXTextArea")
            && field.has_class("editor-kit-container")
            && field.element("AXParent")?.has_class("search-editor-focus")
        {
            Focus::Search
        } else if window.matches("AXSubrole", "AXStandardWindow") && field.is_chat_editor() {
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Outcome {
    // The menu item was never pressed. An explicit paste is safe to offer.
    NotPasted,
    // Even a timed-out AXPress can have reached the client. Never retry it.
    Unconfirmed,
    Confirmed,
}

const SELECTION_LIMIT: Duration = Duration::from_secs(45);
const CONFIRMATION_LIMIT: Duration = Duration::from_secs(4);

/// Only a focused composer can be a destination. For a deliberate button
/// click, allow the current chat without having to search for it again.
fn destination(
    ax: &Element,
    client: &NSRunningApplication,
    current_chat: bool,
    live: &impl Fn() -> bool,
) -> Option<(Element, Element)> {
    if current_chat {
        let (field, Focus::Chat) = ax.focus()? else {
            return None;
        };
        return Some((field, ax.element("AXFocusedWindow")?));
    }
    let initial = ax.previous_editor();
    let bundle = client.bundleURL().filter(|_| live())?;
    open_feishu_search(&bundle);
    let (old, window) = initial?;
    let mut step = Step::Waiting;
    let mut gap = None;
    let start = Instant::now();
    while live() && start.elapsed() < SELECTION_LIMIT {
        thread::sleep(Duration::from_millis(100));
        let focused = ax.focus();
        // Feishu can return focus to the layout while loading the selected
        // conversation. Do not wait through a draft, a different window or
        // a return to the previous editor (including Escape).
        let transient = match &focused {
            None => true,
            Some((field, Focus::Other)) => {
                (field.matches("AXRole", "AXWebArea") || field.matches("AXRole", "AXGroup"))
                    && field.element("AXWindow").is_some_and(|w| w.same(&window))
            }
            _ => false,
        };
        if transient {
            if gap.get_or_insert_with(Instant::now).elapsed() < Duration::from_millis(1500) {
                continue;
            }
            return None;
        }
        gap = None;
        let (field, focus) = focused?;
        step = step.next(focus, focus == Focus::Chat && !old.same(&field));
        match step {
            Step::Waiting if start.elapsed() > Duration::from_secs(3) => return None,
            Step::Waiting | Step::Searching => continue,
            Step::Stop => return None,
            Step::CheckEditor => return Some((field, window)),
        }
    }
    None
}

pub(super) fn run(
    client: &NSRunningApplication,
    generation: isize,
    session: Weak<()>,
    file_name: &str,
    current_chat: bool,
    checking: impl FnOnce(),
) -> Outcome {
    let live = || {
        session.upgrade().is_some()
            && !client.isTerminated()
            && client.isActive()
            && NSPasteboard::generalPasteboard().changeCount() == generation
    };
    let start = Instant::now();
    while !client.isActive() && !current_chat && start.elapsed() < Duration::from_secs(1) {
        thread::sleep(Duration::from_millis(25));
    }
    if !live() || !trusted() {
        return Outcome::NotPasted;
    }
    let Some(ax) = Element::application(client.processIdentifier()) else {
        return Outcome::NotPasted;
    };
    let Some((field, window)) = destination(&ax, client, current_chat, &live) else {
        // A manual paste can move focus to a dialog before the editor
        // becomes observable. Do not offer to paste over that attachment.
        if live() && confirmation::visible(&ax, None, file_name) {
            return Outcome::Unconfirmed;
        }
        return Outcome::NotPasted;
    };
    if !live() {
        return Outcome::NotPasted;
    }
    if confirmation::visible(&ax, Some(&window), file_name) {
        // An existing attachment is not proof of this handoff. Do not add a second copy.
        return Outcome::Unconfirmed;
    }
    let Some(item) = ax.paste_item() else {
        return Outcome::NotPasted;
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
    let empty = editor_empty(length, || field.placeholder_only());
    let same_editor = ax
        .element("AXFocusedUIElement")
        .is_some_and(|current| field.same(&current));
    if !can_paste(same_editor, same_window, empty, enabled)
        || !trusted()
        || !live()
        || start.elapsed() >= SELECTION_LIMIT
    {
        return Outcome::NotPasted;
    }
    // SAFETY: Only the verified client's Paste menu command is invoked.
    // An AX return code cannot tell us whether Feishu accepted the file.
    unsafe {
        AXUIElementPerformAction(&item.0, &NSString::from_str("AXPress"));
    }
    checking();
    let pressed = Instant::now();
    while live() && pressed.elapsed() < CONFIRMATION_LIMIT {
        if confirmation::visible(&ax, Some(&window), file_name) {
            return Outcome::Confirmed;
        }
        thread::sleep(Duration::from_millis(130));
    }
    Outcome::Unconfirmed
}

fn editor_empty(length: Option<isize>, placeholder_only: impl FnOnce() -> bool) -> bool {
    match length {
        Some(0) => true,
        Some(n) if n > 0 => placeholder_only(),
        _ => false,
    }
}

fn can_paste(same_editor: bool, same_window: bool, empty: bool, paste_enabled: bool) -> bool {
    same_editor && same_window && empty && paste_enabled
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
    fn placeholder_requires_positive_evidence_beyond_the_character_count() {
        assert!(editor_empty(Some(0), || unreachable!()));
        assert!(editor_empty(Some(23), || true));
        assert!(!editor_empty(Some(23), || false));
        assert!(!editor_empty(None, || true));
        assert!(!editor_empty(Some(-1), || true));
    }

    #[test]
    fn rejects_unstable_focus_drafts_and_disabled_commands() {
        assert!(can_paste(true, true, true, true));
        assert!(!can_paste(false, true, true, true));
        assert!(!can_paste(true, false, true, true));
        assert!(!can_paste(true, true, false, true));
        assert!(!can_paste(true, true, true, false));
    }
}
