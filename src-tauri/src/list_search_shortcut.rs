//! A focused HTML preview has its own keyboard events. Handle Command-K in
//! the main window without giving preview scripts a command channel.
use objc2::{rc::Retained, runtime::AnyObject, MainThreadMarker};
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags as Flags, NSWindow};
use std::ptr::NonNull;

pub struct Shortcut(Retained<AnyObject>);

impl Shortcut {
    pub fn install(main: *const NSWindow, search: impl Fn() + 'static) -> Option<Self> {
        let main_thread = MainThreadMarker::new()?;
        let handler = block2::RcBlock::new(move |raw: NonNull<NSEvent>| {
            // AppKit lends the event for this callback. Return it unchanged
            // unless this is the main window's search shortcut.
            let event = unsafe { raw.as_ref() };
            let modifiers =
                event.modifierFlags() & (Flags::DeviceIndependentFlagsMask - Flags::CapsLock);
            if modifiers != Flags::Command
                || !event.window(main_thread).is_some_and(|w| {
                    std::ptr::eq(Retained::as_ptr(&w), main)
                        && w.isKeyWindow()
                        && w.attachedSheet().is_none()
                })
                || !event
                    .charactersIgnoringModifiers()
                    .is_some_and(|key| key.to_string().eq_ignore_ascii_case("k"))
            {
                return raw.as_ptr();
            }
            if !event.isARepeat() {
                search();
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
