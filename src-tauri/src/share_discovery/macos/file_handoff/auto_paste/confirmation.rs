//! Read-only recognition of a foreground file confirmation. Only compare
//! labels inside a modal, never inspect messages or invoke its controls.
use super::*;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCopyElementAtPosition(
        app: &AnyObject,
        x: f32,
        y: f32,
        result: *mut *mut AnyObject,
    ) -> i32;
}

impl Element {
    fn geometry(&self, attribute: &str, kind: u32) -> Option<[f64; 2]> {
        let value = self.attribute(attribute)?;
        let mut pair = [0f64; 2];
        // SAFETY: On 64-bit macOS both CGPoint and CGSize have two CGFloat
        // fields. AXValueGetValue writes only for the requested value type.
        unsafe {
            if !matches!(kind, 1 | 2)
                || CFGetTypeID(&value) != AXValueGetTypeID()
                || AXValueGetValue(&value, kind, pair.as_mut_ptr().cast()) == 0
            {
                return None;
            }
        }
        Some(pair)
    }

    pub(super) fn center_element(&self, area: &Element) -> Option<Element> {
        let [x, y] = area.geometry("AXPosition", 1)?;
        let [w, h] = area.geometry("AXSize", 2)?;
        if w <= 0. || h <= 0. {
            return None;
        }
        // SAFETY: A hit test reads the accessibility tree of this app only.
        // Never use the coordinates to click, or as proof of a dialog.
        let element = owned_object(|out| unsafe {
            AXUIElementCopyElementAtPosition(&self.0, (x + w / 2.) as f32, (y + h / 2.) as f32, out)
        })
        .ok()?;
        Self::checked(element)
    }

    fn modal_ancestor(mut self) -> Option<Self> {
        for _ in 0..18 {
            if self.matches("AXSubrole", "AXDialog")
                || self.matches("AXSubrole", "AXSystemDialog")
                || self.matches("AXRole", "AXSheet")
                || self.matches("AXRole", "AXDialog")
                || self.has_class("ud__modal")
                || self.has_class("ud__modal__content")
                || self.has_class("ud__modal-content")
            {
                return Some(self);
            }
            if self.matches("AXRole", "AXWindow") {
                break;
            }
            self = self.element("AXParent")?;
        }
        None
    }

    fn label(&self, key: &str) -> Option<String> {
        Some(
            self.attribute(key)?
                .downcast::<NSString>()
                .ok()?
                .to_string(),
        )
    }
}

#[derive(Default)]
struct Evidence {
    file: bool,
    send: bool,
    cancel: bool,
}

impl Evidence {
    fn observe(&mut self, role: &str, label: &str, expected: &str) -> bool {
        let label = label.trim();
        match role {
            "AXStaticText" | "AXImage" if !expected.is_empty() && label == expected => {
                self.file = true
            }
            "AXButton" if matches!(label, "Send" | "发送" | "傳送" | "發送") => {
                self.send = true
            }
            "AXButton" if matches!(label, "Cancel" | "取消") => self.cancel = true,
            _ => return false,
        }
        true
    }

    fn complete(&self) -> bool {
        self.file && self.send && self.cancel
    }
}

fn contains_attachment(dialog: Element, expected: &str) -> bool {
    let mut evidence = Evidence::default();
    let mut stack = vec![dialog];
    let start = Instant::now();
    for _ in 0..128 {
        if start.elapsed() > Duration::from_millis(300) {
            break;
        }
        let Some(node) = stack.pop() else { break };
        let Some(role) = node.label("AXRole") else {
            continue;
        };
        let keys: &[&str] = match role.as_str() {
            "AXStaticText" => &["AXValue", "AXTitle"],
            "AXImage" | "AXButton" => &["AXTitle", "AXDescription"],
            "AXTextArea" | "AXTextField" | "AXList" | "AXTable" => continue,
            _ => {
                stack.extend(node.children());
                continue;
            }
        };
        for key in keys {
            if let Some(label) = node.label(key) {
                // A single button's title and description cannot prove two actions.
                if evidence.observe(&role, &label, expected) {
                    break;
                }
            }
        }
        if evidence.complete() {
            return true;
        }
    }
    false
}

pub(super) fn visible(app: &Element, window: Option<&Element>, expected: &str) -> bool {
    let Some(front) = app.element("AXFocusedWindow") else {
        return false;
    };
    if front.matches("AXSubrole", "AXDialog")
        || front.matches("AXSubrole", "AXSystemDialog")
        || front.matches("AXRole", "AXSheet")
    {
        return contains_attachment(front, expected);
    }
    // Only look outside the original window when ruling out an existing
    // attachment. Another regular window cannot confirm our paste.
    let window = window.unwrap_or(&front);
    if !front.same(window) {
        return false;
    }
    // Electron sometimes leaves keyboard focus in the underlying web area.
    // In that case walk up from the middle of the same window instead.
    let modal = app
        .element("AXFocusedUIElement")
        .and_then(Element::modal_ancestor)
        .or_else(|| app.center_element(window).and_then(Element::modal_ancestor));
    modal.is_some_and(|dialog| {
        dialog.element("AXWindow").is_some_and(|w| w.same(window))
            && contains_attachment(dialog, expected)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_filename_and_two_actions_in_one_modal() {
        let mut modal = Evidence::default();
        let name = "飞书 示例.md";
        for (role, label) in [
            ("AXButton", "Send"),
            ("AXStaticText", "Cancel"),
            ("AXStaticText", "飞书 示例.md.bak"),
            ("AXTextArea", name),
        ] {
            modal.observe(role, label, name);
        }
        assert!(!modal.complete());
        modal.observe("AXButton", "Cancel", name);
        assert!(!modal.complete());
        modal.observe("AXStaticText", name, name);
        assert!(modal.complete());
    }

    #[test]
    fn localized_button_labels_do_not_count_as_filenames() {
        let mut modal = Evidence::default();
        modal.observe("AXButton", "发送", "发送");
        modal.observe("AXButton", "取消", "发送");
        assert!(!modal.complete());
        modal.observe("AXStaticText", "发送", "发送");
        assert!(modal.complete());
    }
}
