use axisflow_cnc::{interpret, Diagnostic, Geometry, OffsetAssumptions, Options, Point, Status};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::State;

#[derive(Default)]
pub struct AnalysisJob(Mutex<Option<Arc<AtomicBool>>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisSummary {
    status: Status,
    rapid: usize,
    linear: usize,
    arcs: usize,
    end_mm: Option<Point>,
    diagnostic: Option<Diagnostic>,
    assumptions: OffsetAssumptions,
    rapid_segments: Vec<f64>,
    cut_segments: Vec<f64>,
    rapid_ranges: Vec<PlotRange>,
    cut_ranges: Vec<PlotRange>,
    end_system: Option<u8>,
    drawing_incomplete: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlotRange {
    start: usize,
    count: usize,
    line: usize,
    tool: Option<u32>,
    order: usize,
    work_system: Option<u8>,
    start_system: Option<u8>,
}

#[tauri::command]
pub async fn analyze_cnc(
    source: String,
    options: Options,
    job: State<'_, AnalysisJob>,
) -> Result<AnalysisSummary, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut active = job.0.lock().map_err(|error| error.to_string())?;
        if let Some(previous) = active.replace(Arc::clone(&cancelled)) {
            previous.store(true, Ordering::Relaxed);
        }
    }
    let worker_flag = Arc::clone(&cancelled);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let path = interpret(&source, &options, || worker_flag.load(Ordering::Relaxed));
        let mut summary = AnalysisSummary {
            status: path.status,
            rapid: 0,
            linear: 0,
            arcs: 0,
            end_mm: path.motions.last().map(|motion| motion.end_mm),
            diagnostic: path.diagnostic,
            assumptions: path.assumptions,
            rapid_segments: Vec::new(),
            cut_segments: Vec::new(),
            rapid_ranges: Vec::new(),
            cut_ranges: Vec::new(),
            end_system: path.motions.last().and_then(|motion| motion.work_system),
            drawing_incomplete: false,
        };
        const MAX_SEGMENTS: usize = 350_000;
        let mut previous = None;
        for (order, motion) in path.motions.into_iter().enumerate() {
            match motion.geometry {
                Geometry::Rapid => summary.rapid += 1,
                Geometry::Linear => summary.linear += 1,
                Geometry::Arc { .. } => summary.arcs += 1,
            }
            if worker_flag.load(Ordering::Relaxed) {
                summary.status = Status::Cancelled;
                summary.drawing_incomplete = true;
                break;
            }
            let used = (summary.rapid_segments.len() + summary.cut_segments.len()) / 6;
            let start_system = previous
                .filter(|(end, _)| *end == motion.start_mm)
                .map_or(motion.work_system, |(_, system)| system);
            previous = Some((motion.end_mm, motion.work_system));
            match motion.sample(0.05, (MAX_SEGMENTS - used).min(16_384)) {
                Ok(points) => {
                    let (target, ranges) = if motion.geometry == Geometry::Rapid {
                        (&mut summary.rapid_segments, &mut summary.rapid_ranges)
                    } else {
                        (&mut summary.cut_segments, &mut summary.cut_ranges)
                    };
                    ranges.push(PlotRange {
                        start: target.len() / 6,
                        count: points.len() - 1,
                        line: motion.source.line,
                        tool: motion.source.tool,
                        order,
                        work_system: motion.work_system,
                        start_system,
                    });
                    for pair in points.windows(2) {
                        target.extend_from_slice(&pair[0]);
                        target.extend_from_slice(&pair[1]);
                    }
                }
                Err(_) => summary.drawing_incomplete = true,
            }
        }
        summary
    })
    .await
    .map_err(|error| error.to_string());
    let mut active = job.0.lock().map_err(|error| error.to_string())?;
    if active
        .as_ref()
        .is_some_and(|flag| Arc::ptr_eq(flag, &cancelled))
    {
        *active = None;
    }
    result
}

#[tauri::command]
pub fn cancel_cnc_analysis(job: State<'_, AnalysisJob>) -> Result<(), String> {
    if let Some(cancelled) = job.0.lock().map_err(|error| error.to_string())?.as_ref() {
        cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}
