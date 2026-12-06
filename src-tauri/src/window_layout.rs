use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{LogicalSize, PhysicalSize, WebviewWindow, Window, WindowEvent};

#[derive(Clone, Copy, Serialize, Deserialize)]
struct WindowSize {
    width: f64,
    height: f64,
    maximized: bool,
}

impl Default for WindowSize {
    fn default() -> Self {
        Self {
            width: 1260.0,
            height: 800.0,
            maximized: false,
        }
    }
}

pub struct WindowLayout {
    path: PathBuf,
    state: Mutex<WindowSize>,
}

impl WindowLayout {
    pub fn restore(directory: &Path, window: &WebviewWindow) -> Self {
        let path = directory.join("window.json");
        let mut state = WindowSize::default();
        if let Some(saved) = fs::read(&path)
            .ok()
            .filter(|bytes| bytes.len() <= 4096)
            .and_then(|bytes| serde_json::from_slice::<WindowSize>(&bytes).ok())
            .filter(|saved| saved.width.is_finite() && saved.height.is_finite())
        {
            state = saved;
            let limits = window
                .current_monitor()
                .ok()
                .flatten()
                .map(|monitor| {
                    monitor
                        .work_area()
                        .size
                        .to_logical::<f64>(monitor.scale_factor())
                })
                .unwrap_or_else(|| LogicalSize::new(3840.0, 2160.0));
            state.width = state.width.clamp(680.0, limits.width.max(680.0));
            state.height = state.height.clamp(500.0, limits.height.max(500.0));
            let _ = window.set_size(LogicalSize::new(state.width, state.height));
            if state.maximized {
                let _ = window.maximize();
            }
        }
        Self {
            path,
            state: Mutex::new(state),
        }
    }

    pub fn on_event(&self, window: &Window, event: &WindowEvent) -> io::Result<()> {
        if !matches!(
            event,
            WindowEvent::Resized(_) | WindowEvent::CloseRequested { .. }
        ) {
            return Ok(());
        }
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Window layout lock poisoned"))?;
        let minimized = window.is_minimized().unwrap_or(false);
        if !minimized {
            state.maximized = window.is_maximized().unwrap_or(state.maximized);
            if !state.maximized {
                let size = match event {
                    WindowEvent::Resized(size) => Some(*size),
                    _ => window.inner_size().ok(),
                };
                if let (Some(size), Ok(scale)) = (size, window.scale_factor()) {
                    capture_size(&mut state, size, scale);
                }
            }
        }
        if matches!(event, WindowEvent::CloseRequested { .. }) {
            let directory = self
                .path
                .parent()
                .ok_or_else(|| io::Error::other("Window layout parent missing"))?;
            fs::create_dir_all(directory)?;
            let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
            serde_json::to_writer(&mut temporary, &*state)?;
            temporary.as_file().sync_all()?;
            temporary.persist(&self.path)?;
        }
        Ok(())
    }
}

fn capture_size(state: &mut WindowSize, size: PhysicalSize<u32>, scale: f64) {
    let size = size.to_logical::<f64>(scale);
    if size.width >= 679.0
        && size.height >= 499.0
        && size.width.is_finite()
        && size.height.is_finite()
    {
        state.width = size.width;
        state.height = size.height;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_logical_size_and_rejects_minimized_geometry() {
        let mut state = WindowSize::default();
        capture_size(&mut state, PhysicalSize::new(1500, 900), 1.5);
        capture_size(&mut state, PhysicalSize::new(0, 0), 1.0);
        assert_eq!((state.width, state.height), (1000.0, 600.0));
    }
}
