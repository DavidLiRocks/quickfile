//! Placement of the main macOS window in AppKit's global logical coordinates.
use objc2::{
    class, msg_send,
    runtime::{AnyObject, Bool},
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSPoint, NSRect, NSSize, NSString};
use serde::{Deserialize, Serialize};
use std::{
    ptr::NonNull,
    sync::{Arc, Mutex},
};
use tauri::{Manager, WebviewWindow};

// Standard 14-inch MacBook Pro scaled workspace, including the window title bar.
const INITIAL_WIDTH: f64 = 1512.0;
const INITIAL_HEIGHT: f64 = 886.0;
const FULL_SCREEN_MASK: usize = 1 << 14;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl From<NSRect> for Frame {
    fn from(rect: NSRect) -> Self {
        Self {
            x: rect.origin.x,
            y: rect.origin.y,
            width: rect.size.width,
            height: rect.size.height,
        }
    }
}

impl From<Frame> for NSRect {
    fn from(frame: Frame) -> Self {
        Self::new(
            NSPoint::new(frame.x, frame.y),
            NSSize::new(frame.width, frame.height),
        )
    }
}

impl Frame {
    pub(crate) fn valid(self) -> bool {
        self.x.abs() <= 1_000_000.0
            && self.y.abs() <= 1_000_000.0
            && (1.0..=1_000_000.0).contains(&self.width)
            && (1.0..=1_000_000.0).contains(&self.height)
    }

    fn overlap(self, area: Self) -> f64 {
        let width = (self.x + self.width).min(area.x + area.width) - self.x.max(area.x);
        let height = (self.y + self.height).min(area.y + area.height) - self.y.max(area.y);
        width.max(0.0) * height.max(0.0)
    }

    fn fitted(self, area: Self, centered: bool, minimum: NSSize) -> Self {
        let width = self.width.max(minimum.width).min(area.width);
        let height = self.height.max(minimum.height).min(area.height);
        let x = if centered {
            area.x + (area.width - width) / 2.0
        } else {
            self.x.clamp(area.x, area.x + area.width - width)
        };
        let y = if centered {
            area.y + (area.height - height) / 2.0
        } else {
            self.y.clamp(area.y, area.y + area.height - height)
        };
        Self {
            x,
            y,
            width,
            height,
        }
    }
}

fn placement(saved: Option<Frame>, primary: Frame, areas: &[Frame], minimum: NSSize) -> Frame {
    if let Some(saved) = saved.filter(|saved| saved.valid()) {
        let mut area = primary;
        let mut overlap = saved.overlap(primary);
        for &display in areas {
            let intersection = saved.overlap(display);
            if intersection > overlap {
                overlap = intersection;
                area = display;
            }
        }
        return saved.fitted(area, overlap == 0.0, minimum);
    }
    Frame {
        x: 0.0,
        y: 0.0,
        width: INITIAL_WIDTH,
        height: INITIAL_HEIGHT,
    }
    .fitted(primary, true, minimum)
}

#[derive(Default)]
struct Tracker {
    normal: Option<Frame>,
    fullscreen: bool,
}

impl Tracker {
    fn record(&mut self, frame: Frame) {
        if !self.fullscreen && frame.valid() {
            self.normal = Some(frame);
        }
    }
}

pub(crate) struct Placement(Arc<Mutex<Tracker>>);

/// AppKit can reset the traffic lights when its sharing indicator replaces
/// them, without resizing the window. Wry restores the configured inset when
/// its content view draws. Request that draw only on a native layout reset.
fn observe_traffic_lights(window: &AnyObject, left: f64) {
    // Called on the main thread. The close button leads the three standard
    // buttons, which AppKit lays out as a group.
    let close: *mut AnyObject = unsafe { msg_send![window, standardWindowButton: 0usize] };
    let Some(close) = (unsafe { close.as_ref() }) else {
        return;
    };
    let block = block2::RcBlock::new(move |notification: NonNull<NSNotification>| {
        let Some(button) = (unsafe { notification.as_ref() }).object() else {
            return;
        };
        unsafe {
            let frame: NSRect = msg_send![&*button, frame];
            // Ignore Wry's own move back to the configured position.
            if (frame.origin.x - left).abs() < 0.5 {
                return;
            }
            let window: *mut AnyObject = msg_send![&*button, window];
            let Some(window) = window.as_ref() else {
                return;
            };
            let mask: usize = msg_send![window, styleMask];
            if mask & FULL_SCREEN_MASK == 0 {
                let content: *mut AnyObject = msg_send![window, contentView];
                if let Some(content) = content.as_ref() {
                    let _: () = msg_send![content, setNeedsDisplay: Bool::YES];
                }
            }
        }
    });
    unsafe {
        let _: () = msg_send![close, setPostsFrameChangedNotifications: Bool::YES];
        let _ = NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(&NSString::from_str("NSViewFrameDidChangeNotification")),
            Some(close),
            None,
            &block,
        );
    }
}

impl Placement {
    /// Called before the initially hidden main window is shown. AppKit uses one
    /// point coordinate system across displays, including mixed Retina scales.
    pub(crate) fn install(window: &WebviewWindow, saved: Option<Frame>) -> tauri::Result<Self> {
        let ptr = window.ns_window()?;
        let native = unsafe { &*ptr.cast::<AnyObject>() };
        let primary: Option<objc2::rc::Retained<AnyObject>> =
            unsafe { msg_send![class!(NSScreen), mainScreen] };
        let screens: objc2::rc::Retained<AnyObject> =
            unsafe { msg_send![class!(NSScreen), screens] };
        let count: usize = unsafe { msg_send![&*screens, count] };
        let areas: Vec<Frame> = (0..count)
            .filter_map(|index| {
                let screen: objc2::rc::Retained<AnyObject> =
                    unsafe { msg_send![&*screens, objectAtIndex: index] };
                let rect: NSRect = unsafe { msg_send![&*screen, visibleFrame] };
                let area = Frame::from(rect);
                area.valid().then_some(area)
            })
            .collect();
        let primary = primary
            .map(|screen| {
                let rect: NSRect = unsafe { msg_send![&*screen, visibleFrame] };
                Frame::from(rect)
            })
            .filter(|area| area.valid())
            .or_else(|| areas.first().copied());

        if let Some(primary) = primary {
            let frame: NSRect = unsafe { msg_send![native, frame] };
            let layout: NSRect = unsafe { msg_send![native, contentLayoutRect] };
            let minimum = NSSize::new(
                800.0 + (frame.size.width - layout.size.width).max(0.0),
                560.0 + (frame.size.height - layout.size.height).max(0.0),
            );
            let desired = placement(saved, primary, &areas, minimum);
            // Tiny desktop work areas must still be able to open a usable window.
            let min_frame = NSSize::new(
                minimum.width.min(desired.width),
                minimum.height.min(desired.height),
            );
            let desired = NSRect::from(desired);
            unsafe {
                let _: () = msg_send![native, setMinSize: min_frame];
                let _: () = msg_send![native, setFrame: desired, display: Bool::NO];
            }
        }
        let tracker = Arc::new(Mutex::new(Tracker::default()));
        let frame: NSRect = unsafe { msg_send![native, frame] };
        tracker.lock().unwrap().record(frame.into());

        if let Some(position) = window
            .app_handle()
            .config()
            .app
            .windows
            .iter()
            .find(|config| config.label == window.label())
            .and_then(|config| config.traffic_light_position.as_ref())
        {
            observe_traffic_lights(native, position.x);
        }

        // The notification center retains these four window-specific observers
        // for the life of the process. They only capture the in-memory frame.
        let center = NSNotificationCenter::defaultCenter();
        for (name, fullscreen) in [
            ("NSWindowDidMoveNotification", None),
            ("NSWindowDidResizeNotification", None),
            ("NSWindowWillEnterFullScreenNotification", Some(true)),
            ("NSWindowDidExitFullScreenNotification", Some(false)),
        ] {
            let tracker = tracker.clone();
            let block = block2::RcBlock::new(move |notification: NonNull<NSNotification>| {
                let Some(native) = (unsafe { notification.as_ref() }).object() else {
                    return;
                };
                let Ok(mut tracker) = tracker.lock() else {
                    return;
                };
                if let Some(fullscreen) = fullscreen {
                    tracker.fullscreen = fullscreen;
                }
                let mask: usize = unsafe { msg_send![&*native, styleMask] };
                if mask & FULL_SCREEN_MASK == 0 {
                    let frame: NSRect = unsafe { msg_send![&*native, frame] };
                    tracker.record(frame.into());
                }
            });
            unsafe {
                let _ = center.addObserverForName_object_queue_usingBlock(
                    Some(&NSString::from_str(name)),
                    Some(native),
                    None,
                    &block,
                );
            }
        }
        Ok(Self(tracker))
    }

    pub(crate) fn frame(&self) -> Option<Frame> {
        self.0.lock().ok()?.normal
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINIMUM: NSSize = NSSize::new(800.0, 592.0);
    const LARGE: Frame = Frame {
        x: 0.0,
        y: 64.0,
        width: 1920.0,
        height: 1000.0,
    };

    #[test]
    fn first_launch_uses_fourteen_inch_size_and_centers_in_work_area() {
        assert_eq!(
            placement(None, LARGE, &[], MINIMUM),
            Frame {
                x: 204.0,
                y: 121.0,
                width: 1512.0,
                height: 886.0
            },
        );
        let small = Frame {
            x: 200.0,
            y: 48.0,
            width: 1280.0,
            height: 740.0,
        };
        assert_eq!(placement(None, small, &[], MINIMUM), small);
    }

    #[test]
    fn subsequent_launch_preserves_size_and_position_on_a_second_display() {
        let secondary = Frame {
            x: -1440.0,
            y: 20.0,
            width: 1440.0,
            height: 870.0,
        };
        let saved = Frame {
            x: -1350.0,
            y: 90.0,
            width: 1090.0,
            height: 670.0,
        };
        assert_eq!(placement(Some(saved), LARGE, &[secondary], MINIMUM), saved);
        assert_eq!(
            placement(Some(saved), LARGE, &[], MINIMUM),
            Frame {
                x: 415.0,
                y: 229.0,
                ..saved
            },
        );
    }

    #[test]
    fn moved_or_oversized_saved_frame_is_clamped_without_distorting_visible_geometry() {
        let saved = Frame {
            x: 1660.0,
            y: 10.0,
            width: 1050.0,
            height: 1300.0,
        };
        assert_eq!(
            placement(Some(saved), LARGE, &[], MINIMUM),
            Frame {
                x: 870.0,
                y: 64.0,
                width: 1050.0,
                height: 1000.0
            },
        );
        let invalid = Frame {
            width: f64::NAN,
            ..saved
        };
        assert_eq!(
            placement(Some(invalid), LARGE, &[], MINIMUM),
            placement(None, LARGE, &[], MINIMUM)
        );
    }

    #[test]
    fn a_fullscreen_transition_preserves_the_last_normal_frame() {
        let mut tracker = Tracker::default();
        let saved = Frame {
            width: 1000.0,
            height: 650.0,
            ..LARGE
        };
        tracker.record(saved);
        tracker.fullscreen = true;
        tracker.record(LARGE);
        assert_eq!(tracker.normal, Some(saved));
        tracker.fullscreen = false;
        let moved = Frame { x: 90.0, ..saved };
        tracker.record(moved);
        assert_eq!(tracker.normal, Some(moved));
    }
}
