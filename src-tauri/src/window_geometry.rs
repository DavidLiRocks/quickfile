//! Sessions store logical WebView viewport dimensions, not native frame sizes.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

impl Size {
    pub const fn new(width: f64, height: f64) -> Self {
        Self { width, height }
    }

    fn positive(self) -> bool {
        self.width.is_finite() && self.height.is_finite() && self.width > 0.0 && self.height > 0.0
    }

    fn plus(self, other: Self) -> Self {
        Self::new(self.width + other.width, self.height + other.height)
    }
}

pub const MIN_VIEWPORT: Size = Size::new(800.0, 560.0);

#[derive(Debug, PartialEq)]
pub enum GeometryError {
    InvalidSavedSize,
    InvalidMeasurement,
    WorkAreaTooSmall,
}

#[derive(Debug, PartialEq)]
pub struct RestoreSize {
    pub viewport: Size,
    pub setter: Size,
    pub minimum_setter: Size,
}

/// `inner` and `outer` are physical window measurements. `work_area` has already
/// been converted using the monitor's scale, which can differ from the window's.
/// On macOS, Tauri's Visible/Overlay title styles use FullSizeContentView:
/// setContentSize includes chrome that its WebView-based inner_size excludes.
pub fn restore_size(
    saved: Size,
    inner: Size,
    outer: Size,
    scale_factor: f64,
    work_area: Option<Size>,
    setter_includes_chrome: bool,
) -> Result<RestoreSize, GeometryError> {
    if !saved.width.is_finite() || !saved.height.is_finite() {
        return Err(GeometryError::InvalidSavedSize);
    }
    if !inner.positive()
        || !outer.positive()
        || !scale_factor.is_finite()
        || scale_factor <= 0.0
        || outer.width < inner.width
        || outer.height < inner.height
    {
        return Err(GeometryError::InvalidMeasurement);
    }
    let chrome = Size::new(
        (outer.width - inner.width) / scale_factor,
        (outer.height - inner.height) / scale_factor,
    );
    let mut viewport = Size::new(
        saved.width.max(MIN_VIEWPORT.width),
        saved.height.max(MIN_VIEWPORT.height),
    );
    if let Some(area) = work_area {
        if !area.positive() {
            return Err(GeometryError::InvalidMeasurement);
        }
        // The monitor work area bounds the outer frame. Reserve chrome before
        // clamping the viewport, so the frame never exceeds that available size.
        let maximum = Size::new(
            (area.width - chrome.width).floor(),
            (area.height - chrome.height).floor(),
        );
        if maximum.width < MIN_VIEWPORT.width || maximum.height < MIN_VIEWPORT.height {
            return Err(GeometryError::WorkAreaTooSmall);
        }
        viewport.width = viewport.width.min(maximum.width);
        viewport.height = viewport.height.min(maximum.height);
    }
    let setter_chrome = if setter_includes_chrome {
        chrome
    } else {
        Size::new(0.0, 0.0)
    };
    Ok(RestoreSize {
        viewport,
        setter: viewport.plus(setter_chrome),
        minimum_setter: MIN_VIEWPORT.plus(setter_chrome),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_viewport_round_trip_model_is_stable_for_three_cycles() {
        let mut saved = Size::new(1180.0, 704.0);
        for _ in 0..3 {
            let plan = restore_size(
                saved,
                Size::new(2360.0, 1536.0),
                Size::new(2360.0, 1600.0),
                2.0,
                Some(Size::new(1440.0, 768.0)),
                true,
            )
            .unwrap();
            assert_eq!(plan.setter, Size::new(1180.0, 736.0));
            // NSWindow's full-size content includes measured chrome; the CSS
            // viewport persisted on normal exit excludes it.
            saved = Size::new(plan.setter.width, plan.setter.height - 32.0);
            assert_eq!(saved, Size::new(1180.0, 704.0));
        }
    }

    #[test]
    fn compensation_uses_measured_chrome_at_each_window_scale() {
        for scale in [1.0, 1.25, 2.0] {
            for chrome_height in [0.0, 28.0, 32.0, 48.0] {
                let plan = restore_size(
                    Size::new(1180.0, 704.0),
                    Size::new(1180.0 * scale, 704.0 * scale),
                    Size::new(1180.0 * scale, (704.0 + chrome_height) * scale),
                    scale,
                    Some(Size::new(1440.0, 768.0)),
                    true,
                )
                .unwrap();
                assert_eq!(plan.setter, Size::new(1180.0, 704.0 + chrome_height));
                assert_eq!(plan.minimum_setter, Size::new(800.0, 560.0 + chrome_height));
            }
        }
    }

    #[test]
    fn work_area_clamps_outer_frame_and_is_stable_on_the_next_restore() {
        let plan = restore_size(
            Size::new(2200.0, 1400.0),
            Size::new(2360.0, 1536.0),
            Size::new(2360.0, 1600.0),
            2.0,
            Some(Size::new(1440.0, 768.0)),
            true,
        )
        .unwrap();
        assert_eq!(plan.viewport, Size::new(1440.0, 736.0));
        assert_eq!(plan.setter, Size::new(1440.0, 768.0));
        let again = restore_size(
            plan.viewport,
            Size::new(2880.0, 1472.0),
            Size::new(2880.0, 1536.0),
            2.0,
            Some(Size::new(1440.0, 768.0)),
            true,
        )
        .unwrap();
        assert_eq!(again, plan);
    }

    #[test]
    fn minimum_constraints_preserve_an_800_by_560_viewport() {
        let plan = restore_size(
            Size::new(10.0, -1.0),
            Size::new(1180.0, 768.0),
            Size::new(1180.0, 800.0),
            1.0,
            Some(Size::new(1440.0, 768.0)),
            true,
        )
        .unwrap();
        assert_eq!(plan.viewport, MIN_VIEWPORT);
        assert_eq!(plan.setter, Size::new(800.0, 592.0));
        assert_eq!(plan.minimum_setter, plan.setter);
    }

    #[test]
    fn ordinary_inner_size_setters_only_reserve_chrome_for_the_work_area() {
        let plan = restore_size(
            Size::new(1400.0, 1000.0),
            Size::new(1180.0, 768.0),
            Size::new(1196.0, 808.0),
            1.0,
            Some(Size::new(1366.0, 768.0)),
            false,
        )
        .unwrap();
        assert_eq!(plan.viewport, Size::new(1350.0, 728.0));
        assert_eq!(plan.setter, plan.viewport);
        assert_eq!(plan.minimum_setter, MIN_VIEWPORT);
    }

    #[test]
    fn overlay_without_chrome_and_missing_monitor_do_not_add_a_fixed_titlebar() {
        for setter_includes_chrome in [false, true] {
            let plan = restore_size(
                Size::new(1180.0, 704.0),
                Size::new(2360.0, 1408.0),
                Size::new(2360.0, 1408.0),
                2.0,
                None,
                setter_includes_chrome,
            )
            .unwrap();
            assert_eq!(plan.setter, Size::new(1180.0, 704.0));
            assert_eq!(plan.minimum_setter, MIN_VIEWPORT);
        }
    }

    #[test]
    fn a_screen_smaller_than_the_minimum_is_reported_without_shrinking_the_viewport() {
        assert_eq!(
            restore_size(
                Size::new(1180.0, 704.0),
                Size::new(1180.0, 768.0),
                Size::new(1180.0, 800.0),
                1.0,
                Some(Size::new(800.0, 580.0)),
                true,
            ),
            Err(GeometryError::WorkAreaTooSmall)
        );
    }

    #[test]
    fn invalid_saved_or_native_geometry_is_rejected() {
        for (saved, inner, outer, scale, area, error) in [
            (
                Size::new(f64::NAN, 704.0),
                MIN_VIEWPORT,
                MIN_VIEWPORT,
                1.0,
                None,
                GeometryError::InvalidSavedSize,
            ),
            (
                MIN_VIEWPORT,
                MIN_VIEWPORT,
                MIN_VIEWPORT,
                0.0,
                None,
                GeometryError::InvalidMeasurement,
            ),
            (
                MIN_VIEWPORT,
                MIN_VIEWPORT,
                Size::new(799.0, 560.0),
                1.0,
                None,
                GeometryError::InvalidMeasurement,
            ),
            (
                MIN_VIEWPORT,
                MIN_VIEWPORT,
                MIN_VIEWPORT,
                1.0,
                Some(Size::new(f64::INFINITY, 768.0)),
                GeometryError::InvalidMeasurement,
            ),
        ] {
            assert_eq!(
                restore_size(saved, inner, outer, scale, area, true),
                Err(error)
            );
        }
    }
}
