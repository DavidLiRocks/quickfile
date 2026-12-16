//! A nonactivating file card. The user chooses the drop destination and
//! controls sending. Only the drag pasteboard receives the staged file URL.
use super::*;
use crate::settings::messages::message;
use objc2::{define_class, sel, AnyThread, DefinedClass, MainThreadOnly};
use objc2_app_kit::{
    NSButton, NSColor, NSCursor, NSDragOperation, NSDraggingContext, NSDraggingItem,
    NSDraggingSession, NSDraggingSource, NSEvent, NSFont, NSImage, NSImageView, NSLineBreakMode,
    NSPanel, NSScreen, NSTextField, NSView,
};
use objc2_foundation::{MainThreadMarker, NSObjectProtocol, NSPoint, NSRect, NSSize};
use std::cell::Cell;

struct Card {
    panel: Retained<NSPanel>,
    source: Retained<FileDragView>,
    app: AppHandle,
    directory: TempDir,
}

thread_local! {
    static ACTIVE: RefCell<Option<Card>> = const { RefCell::new(None) };
}

pub(super) fn is_dragging() -> bool {
    ACTIVE.with(|slot| {
        slot.borrow()
            .as_ref()
            .is_some_and(|card| card.source.ivars().dragging.get())
    })
}

pub(super) fn close() {
    if let Some(card) = ACTIVE.with(RefCell::take) {
        card.panel.orderOut(None);
    }
}

fn finish(id: Uuid, accepted: bool) {
    let card = ACTIVE.with(|slot| {
        slot.borrow_mut()
            .take_if(|card| card.source.ivars().id == id)
    });
    if let Some(card) = card {
        card.panel.orderOut(None);
        if accepted {
            // The client may still be reading the file after accepting the drop.
            keep_alive(card.app, Lease::Teams(id), card.directory);
        }
    }
}

struct Drag {
    id: Uuid,
    url: Retained<NSURL>,
    icon: Retained<NSImage>,
    dragging: Cell<bool>,
    expired: Cell<bool>,
}

fn operation(context: NSDraggingContext) -> NSDragOperation {
    if context == NSDraggingContext::OutsideApplication {
        NSDragOperation::Copy
    } else {
        NSDragOperation::None
    }
}

fn dragging_item(url: &NSURL) -> Retained<NSDraggingItem> {
    NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), ProtocolObject::from_ref(url))
}

define_class!(
    // SAFETY: Main-thread NSView subclass. All callbacks have the signatures of
    // the corresponding AppKit event handlers and NSDraggingSource methods.
    #[unsafe(super = NSView)]
    #[thread_kind = MainThreadOnly]
    #[ivars = Drag]
    struct FileDragView;

    unsafe impl NSObjectProtocol for FileDragView {}

    impl FileDragView {
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _: Option<&NSEvent>) -> bool { true }

        #[unsafe(method(mouseDownCanMoveWindow))]
        fn mouse_down_can_move_window(&self) -> bool { false }

        #[unsafe(method(resetCursorRects))]
        fn reset_cursor_rects(&self) {
            self.addCursorRect_cursor(self.bounds(), &NSCursor::openHandCursor());
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, _: &NSEvent) {
            // Consume the click without activating QuickFile or starting a drag.
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            let drag = self.ivars();
            if drag.expired.get() || drag.dragging.replace(true) {
                return;
            }
            let point = self.convertPoint_fromView(event.locationInWindow(), None);
            let item = dragging_item(&drag.url);
            let frame = rect(point.x - 20., point.y - 20., 40., 40.);
            // SAFETY: AppKit accepts NSImage for dragging contents.
            unsafe { item.setDraggingFrame_contents(frame, Some(&drag.icon)) };
            self.beginDraggingSessionWithItems_event_source(
                &NSArray::from_slice(&[&*item]), event, ProtocolObject::from_ref(self),
            );
        }

        #[unsafe(method(dismissCard:))]
        fn dismiss(&self, _: &NSButton) {
            finish(self.ivars().id, false);
        }
    }

    unsafe impl NSDraggingSource for FileDragView {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn allowed_operations(&self, _: &NSDraggingSession, context: NSDraggingContext) -> NSDragOperation {
            operation(context)
        }

        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn ended(&self, _: &NSDraggingSession, _: NSPoint, result: NSDragOperation) {
            let drag = self.ivars();
            drag.dragging.set(false);
            let copied = result.contains(NSDragOperation::Copy);
            if copied || drag.expired.get() {
                finish(drag.id, copied);
            }
        }
    }
);

fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

fn expire(id: Uuid) {
    let idle = ACTIVE.with(|slot| {
        let active = slot.borrow();
        let Some(card) = active.as_ref() else {
            return false;
        };
        let drag = card.source.ivars();
        if drag.id != id {
            return false;
        }
        drag.expired.set(true);
        !drag.dragging.get()
    });
    if idle {
        finish(id, false);
    }
}

pub(super) fn show(
    app: AppHandle,
    directory: TempDir,
    path: &Path,
    locale: &str,
) -> Result<(), Error> {
    let mtm = MainThreadMarker::new().ok_or(Error::TargetRejected)?;
    let screen = NSScreen::mainScreen(mtm).ok_or(Error::TargetRejected)?;
    let url = NSURL::from_file_path(path).ok_or(Error::AttachmentUnavailable)?;
    let name = url
        .lastPathComponent()
        .ok_or(Error::AttachmentUnavailable)?;
    let file = url.path().ok_or(Error::AttachmentUnavailable)?;
    let icon = NSWorkspace::sharedWorkspace().iconForFile(&file);
    let label = NSTextField::labelWithString(&name, mtm);
    label.setFont(Some(&NSFont::boldSystemFontOfSize(14.)));
    label.setUsesSingleLineMode(true);
    label.setLineBreakMode(NSLineBreakMode::ByTruncatingMiddle);
    let instruction = NSString::from_str(&message(locale, "share.teamsDragHint", &[]));
    let help = NSTextField::labelWithString(&instruction, mtm);
    help.setFont(Some(&NSFont::systemFontOfSize(13.)));
    help.setTextColor(Some(&NSColor::secondaryLabelColor()));
    help.sizeToFit();
    let width = (help.frame().size.width.ceil() + 106.).max(320.);
    let size = NSSize::new(width, 76.);
    let (panel, content) = hint::panel(mtm, screen.visibleFrame(), size);
    panel.setTitle(&instruction);
    let image = NSImageView::imageViewWithImage(&icon, mtm);
    image.setFrame(rect(13., 17., 42., 42.));
    content.addSubview(&image);
    label.setFrame(rect(64., 39., width - 106., 20.));
    help.setFrameOrigin(NSPoint::new(64., 17.));
    content.addSubview(&label);
    content.addSubview(&help);

    // The transparent view covers both labels and the icon, leaving the close
    // button independent. No drag starts until a real mouseDragged event.
    let id = Uuid::new_v4();
    let source = FileDragView::alloc(mtm).set_ivars(Drag {
        id,
        url,
        icon,
        dragging: Cell::new(false),
        expired: Cell::new(false),
    });
    let frame = rect(0., 0., width - 38., size.height);
    // SAFETY: Initialize this freshly allocated NSView subclass exactly once.
    let source: Retained<FileDragView> = unsafe { msg_send![super(source), initWithFrame: frame] };
    source.setToolTip(Some(&name));
    content.addSubview(&source);
    let close_label = NSString::from_str(&message(locale, "common.close", &[]));
    let symbol = NSImage::imageWithSystemSymbolName_accessibilityDescription(
        &NSString::from_str("xmark.circle.fill"),
        Some(&close_label),
    )
    .ok_or(Error::TargetRejected)?;
    // SAFETY: The panel retains the view, which implements dismissCard:.
    let button = unsafe {
        NSButton::buttonWithImage_target_action(
            &symbol,
            Some(&source),
            Some(sel!(dismissCard:)),
            mtm,
        )
    };
    button.setBordered(false);
    button.setContentTintColor(Some(&NSColor::secondaryLabelColor()));
    button.setToolTip(Some(&close_label));
    button.setFrame(rect(width - 36., 40., 26., 26.));
    content.addSubview(&button);
    hint::hide();
    close();
    panel.orderFrontRegardless();
    ACTIVE.with(|slot| {
        slot.replace(Some(Card {
            panel,
            source,
            app: app.clone(),
            directory,
        }))
    });
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LEASE).await;
        let _ = app.run_on_main_thread(move || expire(id));
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drag_only_offers_copy_to_other_apps() {
        assert_eq!(
            operation(NSDraggingContext::OutsideApplication),
            NSDragOperation::Copy
        );
        assert_eq!(
            operation(NSDraggingContext::WithinApplication),
            NSDragOperation::None
        );
    }

    #[test]
    fn drag_writer_is_one_file_url_with_the_original_name() {
        autoreleasepool(|_| {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("Teams 附件 #1.md");
            std::fs::write(&path, b"saved").unwrap();
            let url = NSURL::from_file_path(&path).unwrap();
            let item = dragging_item(&url);
            let writer = item.item().downcast::<NSURL>().unwrap();
            assert_eq!(writer.to_file_path().as_deref(), Some(path.as_path()));
        });
    }
}
