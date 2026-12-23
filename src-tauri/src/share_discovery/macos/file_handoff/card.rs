//! A nonactivating file card. The user chooses the drop destination and
//! controls sending. The drag session only offers a local file URL.
use super::*;
use crate::settings::messages::message;
use objc2::{define_class, runtime::Bool, sel, AnyThread, DefinedClass, MainThreadOnly};
use objc2_app_kit::{
    NSBackingStoreType, NSBezierPath, NSButton, NSColor, NSCursor, NSDragOperation,
    NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource, NSEvent, NSFont,
    NSImage, NSImageView, NSLineBreakMode, NSPanel, NSScreen, NSStatusWindowLevel, NSTextField,
    NSView, NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView,
    NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{
    MainThreadMarker, NSEdgeInsets, NSObjectProtocol, NSPoint, NSRect, NSSize, NSTimer,
};
use std::cell::Cell;

pub(super) struct Card {
    panel: Retained<NSPanel>,
    source: Retained<FileDragView>,
    paste: Option<PasteHint>,
    app: AppHandle,
    directory: Rc<TempDir>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Restore,
    Manual,
    Authorizing,
    Selecting,
    Ready,
    Focus,
    Checking,
    Unconfirmed,
}

impl Phase {
    fn dismiss_hint(self, elapsed: Duration, dragging: bool) -> bool {
        !dragging
            && match self {
                Self::Manual => elapsed >= Duration::from_secs(15),
                Self::Authorizing => elapsed >= Duration::from_secs(90),
                _ => false,
            }
    }

    fn key(self) -> &'static str {
        match self {
            Self::Restore => "share.feishuDragHint",
            Self::Manual => "share.feishuPasteHint",
            Self::Authorizing => "share.feishuAuthorizing",
            Self::Selecting => "share.feishuAutoHint",
            Self::Ready => "share.feishuReady",
            Self::Focus => "share.feishuFocus",
            Self::Checking => "share.feishuChecking",
            Self::Unconfirmed => "share.feishuUnconfirmed",
        }
    }

    fn needs_permission(self, trusted: bool) -> bool {
        self == Self::Manual || (self == Self::Restore && !trusted)
    }

    fn can_paste(self) -> bool {
        matches!(self, Self::Ready | Self::Focus | Self::Restore)
    }

    fn after(outcome: auto_paste::Outcome, current_chat: bool) -> Option<Self> {
        match outcome {
            auto_paste::Outcome::Confirmed => None,
            auto_paste::Outcome::Unconfirmed => Some(Self::Unconfirmed),
            auto_paste::Outcome::NotPasted if current_chat => Some(Self::Focus),
            auto_paste::Outcome::NotPasted => Some(Self::Ready),
        }
    }
}

struct PasteHint {
    locale: String,
    help: Retained<NSTextField>,
    label: Retained<NSTextField>,
    needs_permission: Cell<bool>,
    action: Retained<NSButton>,
    phase: Cell<Phase>,
    since: Cell<Instant>,
    receipt: AttachmentReceipt,
    client: RefCell<Option<Retained<NSRunningApplication>>>,
    session: Cell<Option<Arc<()>>>,
    // Initially the version observed before opening Feishu. After a copy
    // this tracks our own write so a later user copy cancels the operation.
    generation: Cell<Option<isize>>,
}

impl Drop for PasteHint {
    fn drop(&mut self) {
        // Closing or replacing the card cannot establish delivery.
        let _ = self.receipt.set(AttachmentOutcome::Unconfirmed);
    }
}

impl PasteHint {
    fn show(&self, panel: &NSPanel, phase: Phase) {
        self.phase.set(phase);
        self.since.set(Instant::now());
        if phase == Phase::Unconfirmed {
            let _ = self.receipt.set(AttachmentOutcome::Unconfirmed);
        }
        let text = NSString::from_str(&message(&self.locale, phase.key(), &[]));
        self.help.setStringValue(&text);
        panel.setTitle(&text);
        let needs_permission = phase.needs_permission(auto_paste::trusted());
        self.needs_permission.set(needs_permission);

        let width = panel.frame().size.width - 106.;
        let action = if needs_permission {
            Some("share.feishuEnablePaste")
        } else if phase.can_paste() {
            Some("share.feishuPasteHere")
        } else {
            None
        };
        self.action.setHidden(action.is_none());
        let mut label_width = width;
        if let Some(key) = action {
            self.action
                .setTitle(&NSString::from_str(&message(&self.locale, key, &[])));
            self.action.sizeToFit();
            label_width -= self.action.frame().size.width + 12.;
            self.action
                .setFrameOrigin(NSPoint::new(64. + label_width + 12., 40.));
        }
        self.label.setFrameSize(NSSize::new(label_width, 20.));
    }

    fn lost_clipboard(&self, panel: &NSPanel) {
        self.generation.set(None);
        self.session.take();
        let phase = match self.phase.get() {
            Phase::Checking | Phase::Unconfirmed => Phase::Unconfirmed,
            _ => Phase::Restore,
        };
        self.show(panel, phase);
    }
}

thread_local! {
    static ACTIVE: RefCell<Option<Card>> = const { RefCell::new(None) };
}

fn update(id: Uuid, apply: impl FnOnce(&Card, &PasteHint)) {
    ACTIVE.with(|slot| {
        let active = slot.borrow();
        let Some(card) = active.as_ref().filter(|c| c.source.ivars().id == id) else {
            return;
        };
        if let Some(hint) = &card.paste {
            apply(card, hint);
        }
    });
}

impl Card {
    pub(super) fn receipt(&self) -> DispatchResult {
        match &self.paste {
            Some(hint) => DispatchResult::AwaitingAttachment(hint.receipt.clone()),
            None => DispatchResult::HandedOff,
        }
    }

    pub(super) fn assist(&self, client: Retained<NSRunningApplication>, expected: isize) -> bool {
        let Some(hint) = &self.paste else {
            return false;
        };
        hint.client.replace(Some(client));
        hint.generation.set(Some(expected));
        self.start(hint, false)
    }

    fn start(&self, hint: &PasteHint, current_chat: bool) -> bool {
        let Some(generation) = hint.generation.get() else {
            return false;
        };
        let Some(client) = hint.client.borrow().clone() else {
            return false;
        };
        if NSPasteboard::generalPasteboard().changeCount() != generation {
            hint.lost_clipboard(&self.panel);
            return false;
        }
        if !auto_paste::trusted() {
            // Without Accessibility we cannot observe selection. Copy once
            // up front so the user can still use the client's Paste command.
            if self.copy_attachment(hint).is_some() {
                hint.show(&self.panel, Phase::Manual);
            }
            return false;
        }
        let token = Arc::new(());
        let session = Arc::downgrade(&token);
        hint.session.set(Some(token));
        hint.show(
            &self.panel,
            if current_chat {
                Phase::Checking
            } else {
                Phase::Selecting
            },
        );
        let id = self.source.ivars().id;
        let file = hint.label.stringValue().to_string();
        let app = self.app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let copy = || {
                let request = session.clone();
                let (send, receive) = mpsc::channel();
                let deadline = Instant::now() + Duration::from_millis(800);
                // AppKit, the ownership watcher and lease registration all
                // run on the main thread. Only the AX worker waits for them.
                let _ = app.run_on_main_thread(move || {
                    if request.upgrade().is_none() || Instant::now() >= deadline {
                        return;
                    }
                    update(id, |card, hint| {
                        if !hint.client.borrow().as_ref().is_some_and(|c| c.isActive())
                            || !auto_paste::trusted()
                        {
                            return;
                        }
                        if let Some(generation) = card.copy_attachment(hint) {
                            hint.show(&card.panel, Phase::Checking);
                            let _ = send.send(generation);
                        }
                    });
                });
                receive
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .ok()
            };
            let outcome = autoreleasepool(|_| {
                auto_paste::run(
                    &client,
                    generation,
                    session.clone(),
                    &file,
                    current_chat,
                    copy,
                )
            });
            let _ = app.run_on_main_thread(move || {
                if session.upgrade().is_none() {
                    return;
                }
                if let Some(phase) = Phase::after(outcome, current_chat) {
                    update(id, |card, hint| {
                        hint.session.take();
                        hint.show(&card.panel, phase);
                        if hint.generation.get()
                            != Some(NSPasteboard::generalPasteboard().changeCount())
                        {
                            hint.lost_clipboard(&card.panel);
                        }
                    });
                } else {
                    update(id, |_, hint| {
                        let _ = hint.receipt.set(AttachmentOutcome::Confirmed);
                    });
                    finish(id, false);
                }
            });
        });
        true
    }

    fn copy_attachment(&self, hint: &PasteHint) -> Option<isize> {
        let expected = hint.generation.get()?;
        let path = self.source.ivars().url.to_file_path()?;
        let board = NSPasteboard::generalPasteboard();
        let Ok(generation) = copy_file(&board, expected, &path) else {
            hint.lost_clipboard(&self.panel);
            return None;
        };
        keep_alive(
            self.app.clone(),
            Lease::Clipboard(generation),
            self.directory.clone(),
        );
        hint.generation.set(Some(generation));
        Some(generation)
    }

    fn watch(&self) {
        if self.paste.is_none() {
            return;
        }
        // Clipboard ownership can invalidate the action, but neither a timer
        // nor a change count can tell us that the attachment was accepted.
        let id = self.source.ivars().id;
        let check = block2::RcBlock::new(move |timer: std::ptr::NonNull<NSTimer>| {
            let mut watching = false;
            let mut dismiss = false;
            update(id, |card, hint| {
                watching = true;
                if let Some(generation) = hint.generation.get() {
                    if NSPasteboard::generalPasteboard().changeCount() != generation {
                        hint.lost_clipboard(&card.panel);
                        return;
                    }
                }
                let dragging = card.source.ivars().dragging.get();
                dismiss = hint
                    .phase
                    .get()
                    .dismiss_hint(hint.since.get().elapsed(), dragging);
                if dismiss || dragging {
                    return;
                }
                if hint.phase.get() == Phase::Authorizing {
                    // Only resume a user-requested search. Do not take focus
                    // from Settings or treat the foreground chat as chosen.
                    let active = hint.client.borrow().as_ref().is_some_and(|c| c.isActive());
                    if active && auto_paste::trusted() {
                        card.start(hint, false);
                    }
                } else if hint.needs_permission.get() && auto_paste::trusted() {
                    // An unsolicited permission change is not a selection.
                    let phase = if hint.generation.get().is_some() {
                        Phase::Ready
                    } else {
                        Phase::Restore
                    };
                    hint.show(&card.panel, phase);
                }
            });
            if dismiss {
                finish(id, false);
            }
            if dismiss || !watching {
                // SAFETY: The timer is live during its own callback.
                unsafe { timer.as_ref() }.invalidate();
            }
        });
        // SAFETY: Only the UUID is captured. AppKit schedules
        // this on the current (main) run loop.
        unsafe { NSTimer::scheduledTimerWithTimeInterval_repeats_block(0.5, true, &check) }
            .setTolerance(0.1);
    }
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
            keep_alive(card.app, Lease::Drop(id), card.directory);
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
            let mut allowed = true;
            update(drag.id, |card, hint| {
                if matches!(hint.phase.get(), Phase::Checking | Phase::Unconfirmed) {
                    allowed = false;
                } else if hint.session.take().is_some() || hint.phase.get() == Phase::Authorizing {
                    hint.show(&card.panel, Phase::Ready);
                }
            });
            if !allowed {
                drag.dragging.set(false);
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

        #[unsafe(method(pasteHere:))]
        fn paste_here(&self, _: &NSButton) {
            let drag = self.ivars();
            if drag.expired.get() || drag.dragging.get() { return; }
            update(drag.id, |card, hint| {
                let phase = hint.phase.get();
                if hint.needs_permission.get() {
                    if phase == Phase::Manual {
                        hint.show(&card.panel, Phase::Authorizing);
                    }
                    if !auto_paste::trusted() {
                        auto_paste::request_access();
                    }
                } else if phase.can_paste() {
                    // Only a deliberate action can replace newer clipboard data.
                    if phase == Phase::Restore {
                        hint.generation.set(Some(NSPasteboard::generalPasteboard().changeCount()));
                    }
                    card.start(hint, true);
                }
            });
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

fn position(screen: NSRect, size: NSSize) -> NSRect {
    let origin = NSPoint::new(
        screen.origin.x + screen.size.width - size.width - 16.,
        screen.origin.y + screen.size.height - size.height - 16.,
    );
    NSRect::new(origin, size)
}

// AppKit uses the content view's material mask for both the backdrop and
// the window shadow. A CALayer corner radius alone leaves square blur edges.
fn card_mask() -> Retained<NSImage> {
    const RADIUS: f64 = 16.;
    // Only the center stretches when the localized instruction grows.
    let side = 2. * RADIUS + 1.;
    let draw = block2::RcBlock::new(|bounds: NSRect| {
        NSColor::blackColor().setFill();
        NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(bounds, RADIUS, RADIUS).fill();
        Bool::YES
    });
    let mask = NSImage::imageWithSize_flipped_drawingHandler(NSSize::new(side, side), false, &draw);
    mask.setCapInsets(NSEdgeInsets {
        top: RADIUS,
        left: RADIUS,
        bottom: RADIUS,
        right: RADIUS,
    });
    mask
}

fn panel(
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
    content.setMaskImage(Some(&card_mask()));
    panel.setContentView(Some(&content));
    (panel, content)
}

fn instruction(target: Target, locale: &str) -> Result<String, Error> {
    let key = match target {
        Target::Feishu => "share.feishuDragHint",
        Target::Teams => "share.teamsDragHint",
        _ => return Err(Error::TargetRejected),
    };
    Ok(message(locale, key, &[]))
}

pub(super) fn prepare(
    target: Target,
    app: AppHandle,
    directory: Rc<TempDir>,
    path: &Path,
    locale: &str,
) -> Result<Card, Error> {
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
    let instruction = NSString::from_str(&instruction(target, locale)?);
    let help = NSTextField::labelWithString(&instruction, mtm);
    help.setFont(Some(&NSFont::systemFontOfSize(13.)));
    help.setTextColor(Some(&NSColor::secondaryLabelColor()));
    help.sizeToFit();
    let mut hint_width = help.frame().size.width.ceil();
    if target == Target::Feishu {
        for phase in [
            Phase::Manual,
            Phase::Authorizing,
            Phase::Selecting,
            Phase::Checking,
            Phase::Ready,
            Phase::Focus,
            Phase::Unconfirmed,
        ] {
            help.setStringValue(&NSString::from_str(&message(locale, phase.key(), &[])));
            help.sizeToFit();
            hint_width = hint_width.max(help.frame().size.width.ceil());
        }
        help.setStringValue(&instruction);
        help.setFrameSize(NSSize::new(hint_width, help.frame().size.height));
    }
    let width = (hint_width + 106.).max(320.);
    let size = NSSize::new(width, 76.);
    let (panel, content) = panel(mtm, screen.visibleFrame(), size);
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
    let paste = if target == Target::Feishu {
        // SAFETY: The panel retains the view implementing pasteHere:.
        let action = unsafe {
            NSButton::buttonWithTitle_target_action(
                &NSString::from_str(""),
                Some(&source),
                Some(sel!(pasteHere:)),
                mtm,
            )
        };
        action.setBordered(false);
        action.setFont(Some(&NSFont::systemFontOfSize(12.)));
        action.setContentTintColor(Some(&NSColor::controlAccentColor()));
        action.setHidden(true);
        content.addSubview(&action);
        Some(PasteHint {
            locale: locale.to_owned(),
            help,
            label,
            action,
            needs_permission: Cell::new(false),
            phase: Cell::new(Phase::Restore),
            since: Cell::new(Instant::now()),
            receipt: AttachmentReceipt::default(),
            client: RefCell::new(None),
            session: Cell::new(None),
            generation: Cell::new(None),
        })
    } else {
        None
    };
    Ok(Card {
        panel,
        source,
        paste,
        app,
        directory,
    })
}

pub(super) fn show(card: Card) {
    // A failed preparation or activation must leave the existing card intact.
    close();
    let id = card.source.ivars().id;
    let app = card.app.clone();
    card.watch();
    card.panel.orderFrontRegardless();
    ACTIVE.with(|slot| slot.replace(Some(card)));
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LEASE).await;
        let _ = app.run_on_main_thread(move || expire(id));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authorization_wait_is_bounded_and_never_a_direct_paste_action() {
        assert!(!Phase::Authorizing.can_paste());
        assert!(!Phase::Authorizing.needs_permission(false));
        assert!(!Phase::Authorizing.dismiss_hint(Duration::from_secs(89), false));
        assert!(Phase::Authorizing.dismiss_hint(Duration::from_secs(90), false));
        assert!(!Phase::Authorizing.dismiss_hint(Duration::from_secs(90), true));
    }

    #[test]
    fn only_the_manual_shortcut_hint_times_out_early() {
        let elapsed = Duration::from_secs(15);
        assert!(!Phase::Manual.dismiss_hint(Duration::from_secs(6), false));
        assert!(Phase::Manual.dismiss_hint(elapsed, false));
        assert!(!Phase::Manual.dismiss_hint(elapsed, true));
        for phase in [
            Phase::Restore,
            Phase::Selecting,
            Phase::Ready,
            Phase::Focus,
            Phase::Checking,
            Phase::Unconfirmed,
        ] {
            assert!(!phase.dismiss_hint(elapsed, false));
        }
    }

    #[test]
    fn a_lost_file_url_offers_a_single_paste_action_or_permission_request() {
        assert!(Phase::Restore.can_paste());
        assert!(!Phase::Restore.needs_permission(true));
        assert!(Phase::Restore.needs_permission(false));
        assert!(!Phase::Unconfirmed.can_paste());
        assert!(!Phase::Unconfirmed.needs_permission(false));
    }

    #[test]
    fn only_confirmed_presentation_dismisses_and_only_safe_failures_offer_paste() {
        use auto_paste::Outcome::*;
        for explicit in [false, true] {
            assert_eq!(Phase::after(Confirmed, explicit), None);
            assert!(!Phase::after(Unconfirmed, explicit).unwrap().can_paste());
            assert!(Phase::after(NotPasted, explicit).unwrap().can_paste());
        }
        assert!(!Phase::Checking.can_paste() && !Phase::Selecting.can_paste());
        assert_eq!(Phase::after(NotPasted, true), Some(Phase::Focus));
    }

    #[test]
    fn material_mask_keeps_all_four_corners_transparent() {
        use objc2_app_kit::NSBitmapImageRep;

        autoreleasepool(|_| {
            let mask = card_mask();
            let tiff = mask.TIFFRepresentation().unwrap();
            let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff).unwrap();
            let right = bitmap.pixelsWide() - 1;
            let bottom = bitmap.pixelsHigh() - 1;
            let alpha = |x, y| bitmap.colorAtX_y(x, y).unwrap().alphaComponent();
            for x in [0, right] {
                for y in [0, bottom] {
                    assert_eq!(alpha(x, y), 0.);
                }
            }
            assert_eq!(alpha(right / 2, bottom / 2), 1.);
        });
    }

    #[test]
    fn card_uses_the_upper_right_of_the_visible_display() {
        let display = NSRect::new(NSPoint::new(-1440., -300.), NSSize::new(1440., 876.));
        let frame = position(display, NSSize::new(370., 70.));
        assert_eq!(frame.origin, NSPoint::new(-386., 490.));
        assert_eq!(frame.size, NSSize::new(370., 70.));
    }

    #[test]
    fn only_feishu_has_localized_paste_and_permission_hints() {
        for locale in crate::settings::messages::LOCALES {
            let name = match locale {
                "zh-Hans" => "飞书",
                "zh-Hant" => "飛書",
                _ => "Feishu",
            };
            let paste = message(locale, "share.feishuPasteHint", &[]);
            let automatic = message(locale, "share.feishuAutoHint", &[]);
            assert!(paste.contains(name) && paste.contains("⌘V"));
            assert!(automatic.contains(name) && !automatic.contains("⌘V"));
            assert!(!message(locale, "share.feishuEnablePaste", &[]).is_empty());
            for (target, app) in [(Target::Feishu, name), (Target::Teams, "Teams")] {
                let text = instruction(target, locale).unwrap();
                assert!(
                    text.contains(app) && !text.contains("⌘V"),
                    "{locale}: {text}"
                );
            }
        }
        assert_eq!(
            instruction(Target::Feishu, "zh-Hans").unwrap(),
            "放入飞书将替换剪贴板内容，也可直接拖入"
        );
        assert!(instruction(Target::Wechat, "en").is_err());
    }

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
