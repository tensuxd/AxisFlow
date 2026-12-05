mod arc;
mod interpreter;
mod syntax;

pub use interpreter::interpret;

use serde::{Deserialize, Serialize};

pub type Point = [f64; 3];

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Profile {
    Generic,
    #[default]
    Haas,
    Fanuc,
    SinumerikIso,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub profile: Profile,
    /// Model-space starting point in millimetres.
    pub start_mm: Point,
    /// Origins G54 through G59, in model-space millimetres.
    pub work_offsets_mm: [Option<Point>; 6],
    /// Register H values in millimetres for three-axis Z compensation.
    pub tool_lengths_mm: std::collections::BTreeMap<u32, f64>,
    pub programmed_coordinates: bool,
    /// Permit an explicitly reported zero substitute for absent machine offsets.
    pub automatic_preview: bool,
    pub quick_backplot: bool,
    pub macro_variables: std::collections::BTreeMap<u32, f64>,
    /// Machine-specific auxiliary functions explicitly declared geometry-neutral.
    pub auxiliary_m_codes: Vec<u16>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            profile: Profile::Haas,
            start_mm: [0.0; 3],
            work_offsets_mm: [Some([0.0; 3]), None, None, None, None, None],
            tool_lengths_mm: Default::default(),
            programmed_coordinates: false,
            automatic_preview: false,
            quick_backplot: false,
            macro_variables: Default::default(),
            auxiliary_m_codes: Vec::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Plane {
    Xy,
    Zx,
    Yz,
}

impl Plane {
    /// Ordered axes with a right-handed plane normal.
    pub(crate) fn axes(self) -> [usize; 3] {
        match self {
            Self::Xy => [0, 1, 2],
            Self::Zx => [2, 0, 1],
            Self::Yz => [1, 2, 0],
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Geometry {
    Rapid,
    Linear,
    Arc {
        plane: Plane,
        center_mm: Point,
        sweep_rad: f64,
    },
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Feed {
    MillimetresPerMinute(f64),
    InverseMinutes(f64),
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub line: usize,
    pub column: usize,
    pub program: Option<u32>,
    pub sequence: Option<u32>,
    pub tool: Option<u32>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Motion {
    pub source: Source,
    pub start_mm: Point,
    pub end_mm: Point,
    pub geometry: Geometry,
    pub feed: Option<Feed>,
    /// Active work system, or null for a G53 move.
    pub work_system: Option<u8>,
    pub length_register: Option<u32>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub line: usize,
    pub column: usize,
    pub code: &'static str,
    pub detail: String,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Complete,
    Partial,
    Stopped,
    Cancelled,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Toolpath {
    pub profile: Profile,
    pub status: Status,
    pub motions: Vec<Motion>,
    pub diagnostic: Option<Diagnostic>,
    pub programmed_coordinates: bool,
    pub assumptions: OffsetAssumptions,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OffsetAssumptions {
    pub work_systems: std::collections::BTreeSet<u8>,
    pub length_registers: std::collections::BTreeSet<u32>,
    pub work_system_overlap: bool,
    pub cutter_compensation: bool,
}
#[derive(Debug, PartialEq, Eq)]
pub enum SampleError {
    InvalidTolerance,
    SegmentLimit,
}

impl Motion {
    /// Samples the ideal geometry. Tolerance is maximum planar chord error in mm.
    pub fn sample(
        &self,
        tolerance_mm: f64,
        max_segments: usize,
    ) -> Result<Vec<Point>, SampleError> {
        arc::sample(self, tolerance_mm, max_segments)
    }
}
