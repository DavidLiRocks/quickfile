//! Shared nonactivating panel and Feishu’s short, click-through paste hint.
use crate::settings::messages::message;
use objc2::{rc::Retained, MainThreadOnly};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSFont, NSImage, NSImageSymbolConfiguration, NSImageView, NSPanel,
    NSScreen, NSStatusWindowLevel, NSTextField, NSVisualEffectMaterial, NSVisualEffectState,
    NSVisualEffectView, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{
    MainThreadMarker, NSPoint, NSRect, NSRunLoop, NSRunLoopCommonModes, NSSize, NSString, NSTimer,
};
use std::cell::Cell;

struct Hint {
    panel: Retained<NSPanel>,
    timer: Retained<NSTimer>,
}

thread_local! {
    static VISIBLE: Cell<Option<Hint>> = const { Cell::new(None) };
}

pub(super) fn hide() {
    if let Some(hint) = VISIBLE.with(Cell::take) {
        hint.timer.invalidate();
        hint.panel.orderOut(None);
    }
}

fn position(screen: NSRect, size: NSSize) -> NSRect {
    let origin = NSPoint::new(
        screen.origin.x + screen.size.width - size.width - 16.,
        screen.origin.y + screen.size.height - size.height - 16.,
    );
    NSRect::new(origin, size)
}

pub(super) fn panel(
    mtm: MainThreadMarker,
    screen: NSRect,
    size: NSSize,
) -> (Retained<NSPanel>, Retained<NSVisualEffectView>) {
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(mtm),
        position(screen, size),
        NSWindowStyleMask::NonactivatingPanel | NSWindowStyleMask::Borderless,
        NSBackingStoreType::Buffered,
        false,
    );
    panel.setLevel(NSStatusWindowLevel);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle
            | NSWindowCollectionBehavior::Transient,
    );
    panel.setExcludedFromWindowsMenu(true);
    panel.setHidesOnDeactivate(false);
    panel.setBecomesKeyOnlyIfNeeded(true);
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(true);
    let content = NSVisualEffectView::initWithFrame(
        NSVisualEffectView::alloc(mtm),
        NSRect::new(NSPoint::new(0., 0.), size),
    );
    content.setMaterial(NSVisualEffectMaterial::Popover);
    content.setState(NSVisualEffectState::Active);
    content.setWantsLayer(true);
    if let Some(layer) = content.layer() {
        layer.setCornerRadius(16.);
        layer.setMasksToBounds(true);
    }
    panel.setContentView(Some(&content));
    (panel, content)
}

pub(super) fn show(locale: &str) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Some(screen) = NSScreen::mainScreen(mtm) else {
        return;
    };
    let title = message(locale, "share.feishuCopied", &[]);
    let message = message(locale, "share.feishuPasteHint", &[]);
    let title = NSTextField::labelWithString(&NSString::from_str(&title), mtm);
    title.setFont(Some(&NSFont::boldSystemFontOfSize(14.)));
    title.sizeToFit();
    let message = NSTextField::labelWithString(&NSString::from_str(&message), mtm);
    message.setFont(Some(&NSFont::systemFontOfSize(13.)));
    message.sizeToFit();
    let width = title
        .frame()
        .size
        .width
        .max(message.frame().size.width)
        .ceil()
        + 72.;
    let size = NSSize::new(width, 70.);
    let (panel, content) = panel(mtm, screen.visibleFrame(), size);
    panel.setIgnoresMouseEvents(true);
    if let Some(image) = NSImage::imageWithSystemSymbolName_accessibilityDescription(
        &NSString::from_str("checkmark.circle.fill"),
        None,
    ) {
        let icon = NSImageView::imageViewWithImage(&image, mtm);
        icon.setSymbolConfiguration(Some(
            &NSImageSymbolConfiguration::configurationWithPointSize_weight(23., 0.),
        ));
        icon.setContentTintColor(Some(&NSColor::systemGreenColor()));
        icon.setFrame(NSRect::new(NSPoint::new(14., 19.), NSSize::new(32., 32.)));
        content.addSubview(&icon);
    }
    let title_x = if locale == "ar" {
        width - 18. - title.frame().size.width
    } else {
        54.
    };
    title.setFrameOrigin(NSPoint::new(title_x, 37.));
    message.setFrameOrigin(NSPoint::new(54., 14.));
    content.addSubview(&title);
    content.addSubview(&message);
    hide();
    panel.orderFrontRegardless();
    // A new handoff invalidates the previous timer before displaying its hint.
    // SAFETY: This capture-free block runs only on the main run loop, including
    // during menu tracking. The one-shot timer is invalidated on that same loop.
    let timer = unsafe {
        let callback = block2::RcBlock::new(|_| hide());
        let timer = NSTimer::timerWithTimeInterval_repeats_block(3., false, &callback);
        NSRunLoop::mainRunLoop().addTimer_forMode(&timer, NSRunLoopCommonModes);
        timer
    };
    VISIBLE.with(|slot| slot.set(Some(Hint { panel, timer })));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hint_uses_the_upper_right_of_the_visible_display() {
        let display = NSRect::new(NSPoint::new(-1440., -300.), NSSize::new(1440., 876.));
        let frame = position(display, NSSize::new(370., 70.));
        assert_eq!(frame.origin, NSPoint::new(-386., 490.));
        assert_eq!(frame.size, NSSize::new(370., 70.));
    }

    #[test]
    fn only_feishu_prompts_for_paste_in_every_locale() {
        for locale in crate::settings::messages::LOCALES {
            let feishu = message(locale, "share.feishuPasteHint", &[]);
            let teams = message(locale, "share.teamsDragHint", &[]);
            assert!(feishu.contains("⌘V"), "{locale}");
            assert!(teams.contains("Teams") && !teams.contains("⌘V"), "{locale}");
        }
    }
}
