//! One bounded Feishu search transition. Only the verified client's own
//! Paste menu item can be pressed. Never query a conversation or post keys.
mod confirmation;
use super::*;
use objc2_foundation::NSNumber;
use std::{cell::Cell, sync::Weak, thread};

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
    fn AXUIElementSetAttributeValue(element: &AnyObject, key: &NSString, value: &NSNumber) -> i32;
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

    fn placeholder_caret(&self, length: isize) -> bool {
        let Some(selection) = self.attribute("AXSelectedTextRange") else {
            return false;
        };
        // SAFETY: kAXValueTypeCFRange writes a location and a length, both
        // CFIndex. Requesting the range never fetches any selected text.
        let mut range = [-1isize; 2];
        unsafe {
            CFGetTypeID(&selection) == AXValueGetTypeID()
                && AXValueGetValue(&selection, 4, range.as_mut_ptr().cast()) != 0
                && in_placeholder(range, length)
        }
    }

    // The verified client exposes its placeholder as four static labels,
    // which Chromium includes in AXNumberOfCharacters. Only accept that
    // specific layout with a collapsed caret and disabled send control.
    // The caret can be inside the placeholder even before any input.
    // The control is a sibling of the editor wrapper. Never press it.
    fn placeholder_only(&self, length: isize) -> bool {
        if !self.placeholder_caret(length) {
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

    fn empty(&self) -> bool {
        let length = self
            .attribute("AXNumberOfCharacters")
            .and_then(|v| v.downcast::<NSNumber>().ok())
            .map(|n| n.integerValue());
        editor_empty(length, |n| self.placeholder_only(n))
    }

    // Feishu may focus the page or sidebar while the composer stays visible.
    // Walk layout containers from the end (the editor follows the message
    // list). A candidate must still pass the focus checks before Paste.
    fn chat_editor(&self) -> Option<(Self, Self)> {
        self.editor_in(self.element("AXFocusedWindow")?)
    }

    // Search may already be open when the permission prompt returns. Only
    // use a single regular client window to establish a comparison editor.
    fn behind_search(&self) -> Option<(Self, Self)> {
        let windows = self.attribute("AXWindows")?.downcast::<NSArray>().ok()?;
        let mut candidates = windows
            .into_iter()
            .filter_map(Self::checked)
            .filter(|w| w.matches("AXSubrole", "AXStandardWindow"));
        let only = candidates.next()?;
        if candidates.next().is_some() {
            return None;
        }
        self.editor_in(only)
    }

    fn editor_in(&self, window: Self) -> Option<(Self, Self)> {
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
            let Some(role) = node
                .attribute("AXRole")
                .and_then(|r| r.downcast::<NSString>().ok())
            else {
                continue;
            };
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

    fn exposed(&self, field: &Self) -> bool {
        let Some(mut hit) = self.center_element(field) else {
            return false;
        };
        for _ in 0..8 {
            if hit.same(field) {
                return true;
            }
            let Some(parent) = hit.element("AXParent") else {
                break;
            };
            hit = parent;
        }
        false
    }

    fn is_layout(&self) -> bool {
        self.matches("AXRole", "AXWebArea") || self.matches("AXRole", "AXGroup")
    }

    // Focus only a visible composer in the same window. Automatic selection
    // requires a different editor. Only the card button allows the current one.
    fn focus_editor(
        &self,
        old: Option<&Self>,
        window: &Self,
        layout: &Self,
        live: &impl Fn() -> bool,
    ) -> Option<Self> {
        let (field, front) = self.chat_editor()?;
        if !front.same(window)
            || old.is_some_and(|old| field.same(old))
            || !field.empty()
            || !self.exposed(&field)
            || !self.element("AXFocusedWindow")?.same(window)
            || !self.element("AXFocusedUIElement")?.same(layout)
            || !trusted()
            || !live()
        {
            return None;
        }
        // SAFETY: AXFocused takes a CFBoolean. Only this particular editor
        // can be focused. A successful set is not proof of keyboard focus.
        let status = unsafe {
            AXUIElementSetAttributeValue(
                &field.0,
                &NSString::from_str("AXFocused"),
                &NSNumber::numberWithBool(true),
            )
        };
        if status != 0 {
            return None;
        }
        for _ in 0..6 {
            thread::sleep(Duration::from_millis(50));
            if !live() {
                return None;
            }
            match self.focus()? {
                (focused, Focus::Chat) if focused.same(&field) => return Some(focused),
                (focused, Focus::Other) if focused.same(layout) => continue,
                _ => return None,
            }
        }
        None
    }

    fn focus(&self) -> Option<(Self, Focus)> {
        let field = self.element("AXFocusedUIElement")?;
        let window = field.element("AXWindow")?;
        let kind = if (window.matches("AXSubrole", "AXDialog")
            || window.matches("AXSubrole", "AXSystemDialog"))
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
    FocusReplacement,
    CheckEditor,
    Stop,
}

impl Step {
    fn layout(&self, elapsed: Duration, in_search: bool) -> Self {
        match self {
            _ if elapsed >= LAYOUT_LIMIT => Self::Stop,
            Self::Searching if !in_search && elapsed >= SETTLE_TIME => Self::FocusReplacement,
            Self::Searching => Self::Searching,
            Self::Waiting => Self::Waiting,
            _ => Self::Stop,
        }
    }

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
const LAYOUT_LIMIT: Duration = Duration::from_millis(1500);
const SETTLE_TIME: Duration = Duration::from_millis(400);

/// Only a focused composer can be a destination. For a deliberate button
/// click, allow the current chat without having to search for it again.
fn destination(
    ax: &Element,
    client: &NSRunningApplication,
    current_chat: bool,
    live: &impl Fn() -> bool,
) -> Option<(Element, Element)> {
    if current_chat {
        let (field, focus) = ax.focus()?;
        let window = ax.element("AXFocusedWindow")?;
        let editor = match focus {
            Focus::Chat => field,
            Focus::Other if field.is_layout() && field.element("AXWindow")?.same(&window) => {
                ax.focus_editor(None, &window, &field, live)?
            }
            _ => return None,
        };
        return Some((editor, window));
    }
    let baseline = Instant::now();
    let (old, window, mut search) = loop {
        if !live() {
            return None;
        }
        if let Some((field, Focus::Search)) = ax.focus() {
            // Do not toggle an existing search closed, or mistake its own
            // text field for the previous conversation's editor.
            let (old, window) = ax.behind_search()?;
            break (old, window, Some(field.element("AXWindow")?));
        }
        let initial = ax.chat_editor();
        if initial.is_some() || baseline.elapsed() >= SETTLE_TIME {
            let bundle = client.bundleURL().filter(|_| live())?;
            open_feishu_search(&bundle);
            let (old, window) = initial?;
            break (old, window, None);
        }
        thread::sleep(Duration::from_millis(70));
    };
    let mut step = if search.is_some() {
        Step::Searching
    } else {
        Step::Waiting
    };
    let mut gap = None;
    let mut restored = None;
    let start = Instant::now();
    while live() && start.elapsed() < SELECTION_LIMIT {
        thread::sleep(Duration::from_millis(100));
        let focused = ax.focus();
        // Search may briefly restore the old empty composer while the new
        // page is loading. Never paste into it, even if it stays focused.
        if step == Step::Searching
            && matches!(&focused, Some((field, Focus::Chat)) if field.same(&old))
        {
            if restored.get_or_insert_with(Instant::now).elapsed() < SETTLE_TIME && old.empty() {
                continue;
            }
            return None;
        }
        if restored.is_some_and(|t| t.elapsed() >= SETTLE_TIME) {
            return None;
        }
        let Some((field, focus)) = focused else {
            if gap.get_or_insert_with(Instant::now).elapsed() >= LAYOUT_LIMIT {
                return None;
            }
            continue;
        };
        if focus == Focus::Search {
            let dialog = field.element("AXWindow")?;
            if search
                .as_ref()
                .is_some_and(|previous| !previous.same(&dialog))
            {
                return None;
            }
            search = Some(dialog);
        }
        if focus == Focus::Other && field.is_layout() {
            let front = field.element("AXWindow")?;
            let elapsed = gap.get_or_insert_with(Instant::now).elapsed();
            // Clicking a result moves focus inside the search dialog before
            // it closes. This is neither a destination nor a cancellation.
            let in_search = search.as_ref().is_some_and(|dialog| dialog.same(&front));
            if !in_search && !front.same(&window) {
                if step == Step::Waiting && start.elapsed() < Duration::from_secs(3) {
                    continue;
                }
                return None;
            }
            match step.layout(elapsed, in_search) {
                Step::FocusReplacement => {
                    let focused = ax.focus_editor(Some(&old), &window, &field, live)?;
                    return Some((focused, window));
                }
                Step::Waiting | Step::Searching => continue,
                _ => return None,
            }
        }
        gap = None;
        step = step.next(focus, focus == Focus::Chat && !old.same(&field));
        match step {
            Step::Waiting if start.elapsed() > Duration::from_secs(3) => return None,
            Step::Waiting | Step::Searching => continue,
            Step::Stop | Step::FocusReplacement => return None,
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
    copy: impl FnOnce() -> Option<isize>,
) -> Outcome {
    let generation = Cell::new(generation);
    let live = || {
        session.upgrade().is_some()
            && !client.isTerminated()
            && client.isActive()
            && NSPasteboard::generalPasteboard().changeCount() == generation.get()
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
    let valid_target = || {
        let same_window = field.element("AXWindow").is_some_and(|w| w.same(&window))
            && ax
                .element("AXFocusedWindow")
                .is_some_and(|w| w.same(&window));
        let empty = field.empty();
        let same_editor = ax
            .element("AXFocusedUIElement")
            .is_some_and(|current| field.same(&current));
        can_paste(same_editor, same_window, empty, trusted())
            && live()
            && start.elapsed() < SELECTION_LIMIT
    };
    let enabled = || {
        item.attribute("AXEnabled")
            .and_then(|v| v.downcast::<NSNumber>().ok())
            .is_some_and(|enabled| enabled.boolValue())
    };
    if !prepare_paste(&generation, valid_target, copy, enabled) {
        return Outcome::NotPasted;
    }
    // SAFETY: Only the verified client's Paste menu command is invoked.
    // An AX return code cannot tell us whether Feishu accepted the file.
    unsafe {
        AXUIElementPerformAction(&item.0, &NSString::from_str("AXPress"));
    }
    let pressed = Instant::now();
    while live() && pressed.elapsed() < CONFIRMATION_LIMIT {
        if confirmation::visible(&ax, Some(&window), file_name) {
            return Outcome::Confirmed;
        }
        thread::sleep(Duration::from_millis(130));
    }
    Outcome::Unconfirmed
}

// Copy only after selection. The client may take a moment to enable Paste
// after publication. Check the same destination again before acting.
fn prepare_paste(
    generation: &Cell<isize>,
    valid_target: impl Fn() -> bool,
    copy: impl FnOnce() -> Option<isize>,
    enabled: impl Fn() -> bool,
) -> bool {
    if !valid_target() {
        return false;
    }
    let Some(written) = copy() else {
        return false;
    };
    generation.set(written);
    let copied = Instant::now();
    while !enabled() {
        if !valid_target() || copied.elapsed() >= SETTLE_TIME {
            return false;
        }
        thread::sleep(Duration::from_millis(40));
    }
    valid_target()
}

fn in_placeholder([position, selected]: [isize; 2], length: isize) -> bool {
    selected == 0 && (0..length).contains(&position)
}

fn editor_empty(length: Option<isize>, placeholder_only: impl FnOnce(isize) -> bool) -> bool {
    match length {
        Some(0) => true,
        Some(n) if n > 0 => placeholder_only(n),
        _ => false,
    }
}

fn can_paste(same_editor: bool, same_window: bool, empty: bool, authorized: bool) -> bool {
    same_editor && same_window && empty && authorized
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
    fn result_focus_waits_inside_search_without_ever_focusing_a_chat() {
        assert_eq!(Step::Searching.layout(SETTLE_TIME, true), Step::Searching);
        assert_eq!(Step::Searching.layout(LAYOUT_LIMIT, true), Step::Stop);
        assert_eq!(Step::Searching.next(Focus::Chat, false), Step::Stop);
        assert_eq!(Step::Searching.next(Focus::Chat, true), Step::CheckEditor);
    }

    #[test]
    fn only_a_recent_search_can_move_focus_from_layout_to_a_replacement() {
        assert_eq!(Step::Waiting.layout(SETTLE_TIME, false), Step::Waiting);
        assert_eq!(
            Step::Searching.layout(Duration::ZERO, false),
            Step::Searching
        );
        assert_eq!(
            Step::Searching.layout(SETTLE_TIME, false),
            Step::FocusReplacement
        );
        assert_eq!(Step::Searching.layout(LAYOUT_LIMIT, false), Step::Stop);
        assert_eq!(Step::Stop.layout(SETTLE_TIME, false), Step::Stop);
        assert_eq!(
            Step::FocusReplacement.layout(SETTLE_TIME, false),
            Step::Stop
        );
    }

    #[test]
    fn no_copy_without_a_destination_and_no_paste_after_focus_or_clipboard_loss() {
        let generation = Cell::new(8);
        assert!(!prepare_paste(
            &generation,
            || false,
            || panic!("unexpected copy"),
            || unreachable!()
        ));
        assert_eq!(generation.get(), 8);
        assert!(!prepare_paste(
            &generation,
            || true,
            || None,
            || unreachable!()
        ));
        assert!(!prepare_paste(
            &generation,
            || generation.get() == 8,
            || Some(9),
            || true
        ));
        assert_eq!(generation.get(), 9);
    }

    #[test]
    fn publishes_the_file_once_between_selection_and_paste() {
        let generation = Cell::new(2);
        let checked = Cell::new(false);
        assert!(prepare_paste(
            &generation,
            || {
                checked.set(true);
                true
            },
            || {
                assert!(checked.replace(false));
                Some(3)
            },
            || generation.get() == 3,
        ));
        assert!(checked.get(), "must recheck focus after copying");
    }

    #[test]
    fn a_placeholder_accepts_only_a_collapsed_caret_inside_its_bounds() {
        assert!(in_placeholder([0, 0], 23));
        assert!(in_placeholder([12, 0], 23));
        for range in [[-1, 0], [23, 0], [isize::MAX, 0], [12, 1], [0, 1]] {
            assert!(!in_placeholder(range, 23));
        }
    }

    #[test]
    fn placeholder_requires_positive_evidence_beyond_the_character_count() {
        assert!(editor_empty(Some(0), |_| unreachable!()));
        assert!(editor_empty(Some(23), |_| true));
        assert!(!editor_empty(Some(23), |_| false));
        assert!(!editor_empty(None, |_| true));
        assert!(!editor_empty(Some(-1), |_| true));
    }

    #[test]
    fn rejects_unstable_focus_drafts_and_missing_permission() {
        assert!(can_paste(true, true, true, true));
        assert!(!can_paste(false, true, true, true));
        assert!(!can_paste(true, false, true, true));
        assert!(!can_paste(true, true, false, true));
        assert!(!can_paste(true, true, true, false));
    }
}
