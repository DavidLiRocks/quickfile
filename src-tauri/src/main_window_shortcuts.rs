//! A focused HTML preview has its own keyboard events. Handle reader shortcuts
//! in the main window without giving preview scripts a command channel.
use objc2::{rc::Retained, runtime::AnyObject, MainThreadMarker};
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags as Flags, NSWindow};
use std::ptr::NonNull;

pub struct Shortcut(Retained<AnyObject>);

fn command(key: &str, modifiers: Flags) -> Option<&'static str> {
    if modifiers == (Flags::Control | Flags::Command) || modifiers == Flags::Function {
        return matches!(key, "f" | "F").then_some("view-focus-mode");
    }
    let modifiers = modifiers - Flags::NumericPad;
    if modifiers == (Flags::Command | Flags::Shift) {
        return matches!(key, "+" | "=").then_some("zoom-in");
    }
    if modifiers != Flags::Command {
        return None;
    }
    match key {
        "k" | "K" => Some("listSearch"),
        "=" | "+" => Some("zoom-in"),
        "-" => Some("zoom-out"),
        "0" => Some("zoom-reset"),
        _ => None,
    }
}

impl Shortcut {
    pub fn install(main: *const NSWindow, dispatch: impl Fn(&str) + 'static) -> Option<Self> {
        let main_thread = MainThreadMarker::new()?;
        let handler = block2::RcBlock::new(move |raw: NonNull<NSEvent>| {
            // AppKit lends the event for this callback. Return it unchanged
            // unless this is a main window shortcut.
            let event = unsafe { raw.as_ref() };
            let modifiers =
                event.modifierFlags() & (Flags::DeviceIndependentFlagsMask - Flags::CapsLock);
            if !modifiers.intersects(Flags::Command | Flags::Function)
                || !event.window(main_thread).is_some_and(|w| {
                    std::ptr::eq(Retained::as_ptr(&w), main)
                        && w.isKeyWindow()
                        && w.attachedSheet().is_none()
                })
            {
                return raw.as_ptr();
            }
            let Some(action) = event
                .charactersIgnoringModifiers()
                .and_then(|key| command(&key.to_string(), modifiers))
            else {
                return raw.as_ptr();
            };
            if !event.isARepeat() || matches!(action, "zoom-in" | "zoom-out") {
                dispatch(action);
            }
            std::ptr::null_mut()
        });
        unsafe {
            NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &handler)
        }
        .map(Self)
    }
}

impl Drop for Shortcut {
    fn drop(&mut self) {
        // The run loop owns this token and removes it once on the main thread.
        unsafe { NSEvent::removeMonitor(&self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fullscreen_shortcuts_target_focus_mode_and_leave_find_alone() {
        for modifiers in [Flags::Control | Flags::Command, Flags::Function] {
            assert_eq!(command("f", modifiers), Some("view-focus-mode"));
            assert_eq!(command("F", modifiers), Some("view-focus-mode"));
            assert_eq!(command("f", modifiers | Flags::Shift), None);
            assert_eq!(command("k", modifiers), None);
        }
        assert_eq!(command("f", Flags::Command), None);
        assert_eq!(command("f", Flags::Command | Flags::Option), None);
    }

    #[test]
    fn reader_commands_match_only_the_requested_chords() {
        for (key, action) in [
            ("k", "listSearch"),
            ("=", "zoom-in"),
            ("+", "zoom-in"),
            ("-", "zoom-out"),
            ("0", "zoom-reset"),
        ] {
            assert_eq!(command(key, Flags::Command), Some(action));
            assert_eq!(command(key, Flags::Command | Flags::Option), None);
            assert_eq!(command(key, Flags::Control), None);
        }
        assert_eq!(command("+", Flags::Command | Flags::Shift), Some("zoom-in"));
        assert_eq!(command("-", Flags::Command | Flags::NumericPad), Some("zoom-out"));
        assert_eq!(command("K", Flags::Command | Flags::Shift), None);
        assert_eq!(command(")", Flags::Command | Flags::Shift), None);
    }
}
