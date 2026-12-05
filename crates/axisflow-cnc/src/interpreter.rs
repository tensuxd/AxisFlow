use crate::syntax::{parse, Block, Word};
use crate::{
    arc, Diagnostic, Feed, Geometry, Motion, OffsetAssumptions, Options, Plane, Point, Profile,
    Source, Status, Toolpath,
};

const MAX_INPUT: usize = 8 * 1024 * 1024;
const MAX_MOTIONS: usize = 250_000;
const MAX_MM: f64 = 1e9;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Rapid,
    Linear,
    Clockwise,
    Counterclockwise,
    Off,
}

#[derive(Clone, Copy)]
struct Drill {
    depth: f64,
    retract: f64,
    initial: f64,
    work: usize,
}

struct State {
    position: Point,
    mode: Mode,
    plane: Plane,
    scale: f64,
    absolute: bool,
    work: usize,
    inverse_time: bool,
    feed: Option<Feed>,
    program: Option<u32>,
    pending_tool: Option<u32>,
    tool: Option<u32>,
    length: Option<(u32, f64)>,
    work_offsets: [[Option<f64>; 3]; 6],
    tool_lengths: std::collections::BTreeMap<u32, f64>,
    assumptions: OffsetAssumptions,
    position_known: [bool; 3],
    work_systems_used: [bool; 6],
    skipped: Option<Diagnostic>,
    cutter_compensation: bool,
    drill: Option<Drill>,
    return_to_initial: bool,
}

impl State {
    fn new(options: &Options) -> Self {
        Self {
            position: options.start_mm,
            mode: Mode::Rapid,
            plane: Plane::Xy,
            scale: 1.0,
            absolute: true,
            work: 0,
            inverse_time: false,
            feed: None,
            program: None,
            pending_tool: None,
            tool: None,
            length: None,
            work_offsets: options
                .work_offsets_mm
                .map(|offset| offset.map_or([None; 3], |point| point.map(Some))),
            tool_lengths: options.tool_lengths_mm.clone(),
            assumptions: OffsetAssumptions::default(),
            position_known: [true; 3],
            work_systems_used: [false; 6],
            skipped: None,
            cutter_compensation: false,
            drill: None,
            return_to_initial: true,
        }
    }
}

#[derive(Default)]
struct Words {
    addresses: [Option<Word>; 26],
    groups: [Option<Word>; 12],
    misc: Vec<Word>,
}

impl Words {
    fn address(&self, letter: u8) -> Option<Word> {
        self.addresses[usize::from(letter - b'A')]
    }

    fn group(&self, index: usize) -> Option<u16> {
        self.groups[index].map(|word| word.value as u16)
    }

    fn first_motion_word(&self) -> Option<Word> {
        b"XYZIJKR"
            .iter()
            .filter_map(|&letter| self.address(letter))
            .min_by_key(|word| word.column)
    }
}

fn diagnostic(
    line: usize,
    column: usize,
    code: &'static str,
    detail: impl Into<String>,
) -> Diagnostic {
    Diagnostic {
        line,
        column,
        code,
        detail: detail.into(),
    }
}

fn word_error(line: usize, word: Word, code: &'static str) -> Diagnostic {
    diagnostic(
        line,
        word.column,
        code,
        format!("{}{}", char::from(word.address), word.value),
    )
}

fn code(word: Word) -> Option<u16> {
    (word.value >= 0.0 && word.value <= u16::MAX.into() && word.value.fract() == 0.0)
        .then_some(word.value as u16)
}

fn auxiliary_group(word: Word) -> Option<u8> {
    match code(word) {
        Some(0..=2 | 6 | 30) => Some(0),
        Some(3..=5) => Some(1),
        Some(8 | 9) => Some(2),
        _ => None,
    }
}

fn classify(words: &[Word], line: usize, options: &Options) -> Result<Words, Diagnostic> {
    let mut result = Words::default();
    for &word in words {
        let slot = match word.address {
            b'G' => {
                let group = match code(word) {
                    Some(0..=3) => 0,
                    Some(17..=19) => 1,
                    Some(20 | 21) => 2,
                    Some(90 | 91) => 3,
                    Some(54..=59) => 4,
                    Some(93 | 94) => 5,
                    Some(40..=42) => 6,
                    Some(43 | 44 | 49) => 7,
                    Some(4 | 10 | 28 | 53) => 8,
                    Some(80 | 81) => 9,
                    Some(291) if options.profile == Profile::SinumerikIso => 10,
                    Some(98 | 99) => 11,
                    _ => return Err(word_error(line, word, "unsupportedGCode")),
                };
                &mut result.groups[group]
            }
            b'M' => {
                match code(word) {
                    Some(0..=6 | 8 | 9 | 30) => {}
                    Some(7 | 31 | 33..=35 | 88 | 89) if options.profile == Profile::Haas => {}
                    Some(97) if options.profile == Profile::Haas => {
                        return Err(word_error(line, word, "unsupportedSubprogram"));
                    }
                    Some(98 | 99) => return Err(word_error(line, word, "unsupportedSubprogram")),
                    Some(number)
                        if !matches!(number, 17 | 97)
                            && options.auxiliary_m_codes.contains(&number) => {}
                    Some(31 | 33) => return Err(word_error(line, word, "machineSpecificMCode")),
                    _ => return Err(word_error(line, word, "unsupportedMCode")),
                }
                let limit = if options.profile == Profile::SinumerikIso {
                    5
                } else {
                    1
                };
                let group = auxiliary_group(word);
                if result.misc.len() >= limit
                    || result.misc.iter().any(|previous| {
                        previous.value == word.value
                            || (group.is_some() && group == auxiliary_group(*previous))
                    })
                {
                    return Err(word_error(line, word, "conflictingWords"));
                }
                result.misc.push(word);
                continue;
            }
            b'A' | b'B' | b'C' => return Err(word_error(line, word, "rotaryAxis")),
            b'X' | b'Y' | b'Z' | b'I' | b'J' | b'K' | b'R' | b'F' | b'S' | b'T' | b'N' | b'O'
            | b'P' | b'H' | b'L' | b'D' => &mut result.addresses[usize::from(word.address - b'A')],
            _ => return Err(word_error(line, word, "unsupportedAddress")),
        };
        if slot.replace(word).is_some() {
            return Err(word_error(line, word, "conflictingWords"));
        }
    }
    Ok(result)
}

fn id(word: Word, line: usize) -> Result<u32, Diagnostic> {
    if word.value < 0.0 || word.value > u32::MAX.into() || word.value.fract() != 0.0 {
        return Err(word_error(line, word, "invalidIdentifier"));
    }
    Ok(word.value as u32)
}

fn bounded(point: Point) -> bool {
    point.iter().all(|coordinate| coordinate.abs() <= MAX_MM)
}

fn work_offset(
    state: &mut State,
    options: &Options,
    work: usize,
    axis: usize,
    line: usize,
    column: usize,
) -> Result<f64, Diagnostic> {
    if let Some(value) = state.work_offsets[work][axis] {
        return Ok(value);
    }
    let system = (work + 54) as u8;
    if options.automatic_preview || options.quick_backplot {
        state.assumptions.work_systems.insert(system);
        return Ok(0.0);
    }
    Err(diagnostic(
        line,
        column,
        "missingWorkOffset",
        format!("G{system} {}", char::from(b"XYZ"[axis])),
    ))
}

fn tool_length(
    state: &mut State,
    options: &Options,
    number: u32,
    line: usize,
    column: usize,
) -> Result<f64, Diagnostic> {
    if let Some(value) = state.tool_lengths.get(&number) {
        return Ok(*value);
    }
    if options.automatic_preview {
        state.assumptions.length_registers.insert(number);
        return Ok(0.0);
    }
    Err(diagnostic(
        line,
        column,
        "missingToolLength",
        format!("H{number}"),
    ))
}

fn write_offsets(
    state: &mut State,
    options: &Options,
    block: &Words,
    words: &[Word],
    line: usize,
) -> Result<(), Diagnostic> {
    let error = || diagnostic(line, words[0].column, "invalidOffsetWrite", "G10");
    let kind = block.address(b'L').and_then(code).ok_or_else(error)?;
    let register = id(block.address(b'P').ok_or_else(error)?, line)?;
    let allowed: &[u8] = match kind {
        2 => b"NGLPXYZ",
        10 => b"NGLPR",
        _ => return Err(error()),
    };
    if words.iter().any(|word| {
        !allowed.contains(&word.address)
            || (word.address == b'G' && !matches!(code(*word), Some(10 | 20 | 21 | 90 | 91)))
    }) {
        return Err(error());
    }
    match kind {
        2 if (1..=6).contains(&register)
            && b"XYZ".iter().any(|&letter| block.address(letter).is_some()) =>
        {
            let work = register as usize - 1;
            for (axis, letter) in b"XYZ".iter().copied().enumerate() {
                if let Some(word) = block.address(letter) {
                    let base = if state.absolute {
                        0.0
                    } else {
                        work_offset(state, options, work, axis, line, word.column)?
                    };
                    let value = base + word.value * state.scale;
                    if value.abs() > MAX_MM {
                        return Err(word_error(line, word, "coordinateLimit"));
                    }
                    state.work_offsets[work][axis] = Some(value);
                }
            }
        }
        10 if register > 0
            && (state.tool_lengths.contains_key(&register) || state.tool_lengths.len() < 1024)
            && (options.programmed_coordinates
                || options.quick_backplot
                || !state.length.is_some_and(|(active, _)| active == register)) =>
        {
            let word = block.address(b'R').ok_or_else(error)?;
            let base = if state.absolute {
                0.0
            } else {
                tool_length(state, options, register, line, word.column)?
            };
            let value = base + word.value * state.scale;
            if value.abs() > MAX_MM {
                return Err(word_error(line, word, "coordinateLimit"));
            }
            state.tool_lengths.insert(register, value);
        }
        _ => return Err(error()),
    }
    Ok(())
}

fn apply_length(
    state: &mut State,
    options: &Options,
    block: &Words,
    line: usize,
    column: usize,
) -> Result<(), Diagnostic> {
    let command = block.group(7);
    let register = block.address(b'H');
    if command.is_none() && register.is_none() {
        return Ok(());
    }
    let error = |code, detail| diagnostic(line, column, code, detail);
    if options.quick_backplot {
        if command == Some(49) {
            state.length = None;
        } else if let Some(word) = register {
            let number = id(word, line)?;
            state.length = (number != 0).then_some((number, 0.0));
        }
        return Ok(());
    }
    if command == Some(49) && register.is_some() {
        return Err(error("invalidLengthBlock", "G49/H"));
    }
    let setting = match (command, register) {
        (Some(49), None) => None,
        (Some(43 | 44), Some(word)) => {
            let number = id(word, line)?;
            if number == 0 {
                None
            } else {
                let length = if options.programmed_coordinates {
                    0.0
                } else {
                    tool_length(state, options, number, line, word.column)?
                };
                Some((number, if command == Some(44) { -length } else { length }))
            }
        }
        _ => return Err(error("invalidLengthBlock", "G43/G44/H")),
    };
    if block.group(8) == Some(4)
        || ((command != Some(49) || state.length.is_some())
            && !matches!(state.mode, Mode::Rapid | Mode::Linear))
    {
        return Err(error("invalidLengthBlock", "G43/G44/G49"));
    }
    let old_mm = state.length.map_or(0.0, |(_, length)| length);
    let new_mm = setting.map_or(0.0, |(_, length)| length);
    if old_mm != new_mm
        && (!state.absolute || block.address(b'Z').is_none() || block.group(8) == Some(53))
    {
        return Err(error("invalidLengthBlock", "G43/G44/G49"));
    }
    state.length = setting;
    Ok(())
}

fn drill_block(
    state: &mut State,
    options: &Options,
    block: &Words,
    words: &[Word],
    source: Source,
    motions: &mut Vec<Motion>,
) -> Result<(), Diagnostic> {
    let error = || diagnostic(source.line, source.column, "invalidDrillingCycle", "G81");
    if !state.absolute
        || state.plane != Plane::Xy
        || state.inverse_time
        || state.cutter_compensation
        || !state.position_known.iter().all(|known| *known)
        || !block.misc.is_empty()
        || words.iter().any(|word| !b"NGXYZRF".contains(&word.address))
    {
        return Err(error());
    }
    let start = state.position;
    let mut cycle = if block.group(9) == Some(81) {
        if block.address(b'Z').is_none() || block.address(b'R').is_none() {
            return Err(error());
        }
        Drill {
            depth: 0.0,
            retract: 0.0,
            initial: start[2],
            work: state.work,
        }
    } else {
        state.drill.ok_or_else(error)?
    };
    if cycle.work != state.work {
        return Err(error());
    }
    for (address, target) in [(b'Z', &mut cycle.depth), (b'R', &mut cycle.retract)] {
        if let Some(word) = block.address(address) {
            *target = work_offset(state, options, state.work, 2, source.line, word.column)?
                + word.value * state.scale
                + state.length.map_or(0.0, |(_, length)| length);
        }
    }
    if cycle.depth > cycle.retract || state.feed.is_none() {
        return Err(error());
    }
    let mut hole = start;
    for (axis, letter) in b"XY".iter().copied().enumerate() {
        if let Some(word) = block.address(letter) {
            hole[axis] = work_offset(state, options, state.work, axis, source.line, word.column)?
                + word.value * state.scale;
        }
    }
    let entry = start[2].max(cycle.retract);
    let exit = if state.return_to_initial {
        cycle.initial.max(cycle.retract)
    } else {
        cycle.retract
    };
    let targets = [
        ([start[0], start[1], entry], Geometry::Rapid),
        ([hole[0], hole[1], entry], Geometry::Rapid),
        ([hole[0], hole[1], cycle.retract], Geometry::Rapid),
        ([hole[0], hole[1], cycle.depth], Geometry::Linear),
        ([hole[0], hole[1], exit], Geometry::Rapid),
    ];
    if targets.iter().any(|(point, _)| !bounded(*point)) {
        return Err(error());
    }
    for (end, geometry) in targets {
        if end == state.position {
            continue;
        }
        motions.push(Motion {
            source,
            start_mm: state.position,
            end_mm: end,
            geometry,
            feed: if geometry == Geometry::Linear {
                state.feed
            } else {
                None
            },
            work_system: Some((state.work + 54) as u8),
            length_register: state.length.map(|(number, _)| number),
        });
        state.position = end;
    }
    state.drill = Some(cycle);
    state.work_systems_used[state.work] = true;
    Ok(())
}

fn apply_block(
    state: &mut State,
    options: &Options,
    line: usize,
    words: &[Word],
    motions: &mut Vec<Motion>,
) -> Result<(Option<Motion>, bool), Diagnostic> {
    let block = classify(words, line, options)?;
    let first = words[0].column;
    if block.group(10).is_some() {
        if words.iter().any(|word| {
            !matches!(word.address, b'N') && !(word.address == b'G' && code(*word) == Some(291))
        }) {
            return Err(diagnostic(line, first, "invalidIsoSwitch", "G291"));
        }
        return Ok((None, false));
    }
    let finished = block
        .misc
        .iter()
        .any(|&word| matches!(code(word), Some(2 | 30)));
    let move_word = block.first_motion_word();
    let sequence = block.address(b'N').map(|word| id(word, line)).transpose()?;
    if let Some(word) = block.address(b'O') {
        if state.program.is_some()
            || words
                .iter()
                .any(|other| !matches!(other.address, b'N' | b'O'))
        {
            return Err(word_error(line, word, "unexpectedProgram"));
        }
        state.program = Some(id(word, line)?);
    }

    if let Some(value) = block.group(0) {
        state.drill = None;
        state.mode = match value {
            0 => Mode::Rapid,
            1 => Mode::Linear,
            2 => Mode::Clockwise,
            3 => Mode::Counterclockwise,
            _ => unreachable!("only interpolation codes occupy group 01"),
        };
    } else if block.group(9) == Some(80) {
        state.mode = Mode::Off;
        state.drill = None;
    }
    if let Some(value) = block.group(1) {
        state.plane = match value {
            17 => Plane::Xy,
            18 => Plane::Zx,
            _ => Plane::Yz,
        };
    }
    if let Some(value) = block.group(2) {
        state.scale = if value == 20 { 25.4 } else { 1.0 };
    }
    if let Some(value) = block.group(3) {
        state.absolute = value == 90;
    }
    if block.group(8) == Some(10) {
        write_offsets(state, options, &block, words, line)?;
        return Ok((None, false));
    }
    if let Some(value) = block.group(4) {
        state.work = usize::from(value - 54);
    }
    if let Some(value) = block.group(11) {
        state.return_to_initial = value == 98;
    }
    if let Some(value) = block.group(6) {
        state.cutter_compensation = value != 40;
        state.assumptions.cutter_compensation |= state.cutter_compensation;
    }
    if let Some(word) = block.address(b'D') {
        if !state.cutter_compensation {
            return Err(word_error(line, word, "unsupportedAddress"));
        }
        id(word, line)?;
        state.assumptions.cutter_compensation = true;
    }
    if let Some(value) = block.group(5) {
        let next = value == 93;
        if state.inverse_time != next {
            state.feed = None;
        }
        state.inverse_time = next;
    }
    let feed_word = block.address(b'F');
    if let Some(word) = feed_word {
        let feed = if state.inverse_time {
            word.value
        } else {
            word.value * state.scale
        };
        if !(0.0..=MAX_MM).contains(&feed) || feed == 0.0 {
            return Err(word_error(line, word, "invalidFeed"));
        }
        state.feed = Some(if state.inverse_time {
            Feed::InverseMinutes(feed)
        } else {
            Feed::MillimetresPerMinute(feed)
        });
    }
    if let Some(word) = block.address(b'S') {
        if word.value < 0.0 {
            return Err(word_error(line, word, "invalidSpindleSpeed"));
        }
    }
    if let Some(word) = block.address(b'T') {
        state.pending_tool = Some(id(word, line)?);
    }
    if block.misc.iter().any(|&word| code(word) == Some(6)) {
        if let Some(word) = move_word {
            return Err(word_error(line, word, "motionWithToolChange"));
        }
        state.tool = state.pending_tool;
    }

    let nonmodal = block.group(8);
    apply_length(state, options, &block, line, first)?;
    if nonmodal == Some(28) && options.quick_backplot {
        if state.drill.is_some()
            || block.group(9) == Some(81)
            || move_word.is_none()
            || b"IJKR"
                .iter()
                .any(|&letter| block.address(letter).is_some())
        {
            return Err(diagnostic(line, first, "unsupportedGCode", "G28"));
        }
        for (axis, &letter) in b"XYZ".iter().enumerate() {
            if block.address(letter).is_some() {
                state.position_known[axis] = false;
            }
        }
        state
            .skipped
            .get_or_insert_with(|| diagnostic(line, first, "unknownMachineOrigin", "G28"));
        return Ok((None, finished));
    }
    if nonmodal == Some(28) {
        return Err(diagnostic(line, first, "unsupportedGCode", "G28"));
    }
    if block.group(9) == Some(81) || (state.drill.is_some() && move_word.is_some()) {
        if nonmodal.is_some() || block.group(0).is_some() {
            return Err(diagnostic(line, first, "invalidDrillingCycle", "G81"));
        }
        drill_block(
            state,
            options,
            &block,
            words,
            Source {
                line,
                column: move_word.map_or(first, |word| word.column),
                program: state.program,
                sequence,
                tool: state.tool,
            },
            motions,
        )?;
        return Ok((None, finished));
    }
    if nonmodal == Some(4) {
        let valid_delay = block.address(b'P').is_some_and(|word| word.value >= 0.0);
        if !valid_delay
            || move_word.is_some()
            || block.group(0).is_some()
            || block.address(b'L').is_some()
        {
            return Err(diagnostic(line, first, "unsupportedDwell", "G4"));
        }
        return Ok((None, finished));
    }
    if let Some(word) = block.address(b'P').or_else(|| block.address(b'L')) {
        return Err(word_error(line, word, "unsupportedAddress"));
    }

    let machine = nonmodal == Some(53);
    if machine
        && !options.quick_backplot
        && !options.programmed_coordinates
        && state
            .length
            .is_some_and(|(register, _)| state.tool_lengths.contains_key(&register))
    {
        return Err(diagnostic(line, first, "machineMoveWithLength", "G53"));
    }
    if machine && (!state.absolute || state.mode != Mode::Rapid || move_word.is_none()) {
        return Err(diagnostic(line, first, "invalidMachineMove", "G53"));
    }
    let Some(anchor) = move_word else {
        return Ok((None, finished));
    };
    if machine && options.quick_backplot {
        if b"IJKR"
            .iter()
            .any(|&letter| block.address(letter).is_some())
        {
            return Err(diagnostic(line, anchor.column, "invalidMachineMove", "G53"));
        }
        for (axis, &letter) in b"XYZ".iter().enumerate() {
            if block.address(letter).is_some() {
                state.position_known[axis] = false;
            }
        }
        state
            .skipped
            .get_or_insert_with(|| diagnostic(line, anchor.column, "unknownMachineOrigin", "G53"));
        return Ok((None, finished));
    }
    let arc_mode = matches!(state.mode, Mode::Clockwise | Mode::Counterclockwise);
    if state.mode == Mode::Off {
        return Err(word_error(line, anchor, "missingMotionMode"));
    }
    if !arc_mode {
        if let Some(word) = b"IJKR".iter().find_map(|&letter| block.address(letter)) {
            return Err(word_error(line, word, "unexpectedArcWord"));
        }
    }
    if state.inverse_time && state.mode != Mode::Rapid && feed_word.is_none() {
        return Err(word_error(line, anchor, "missingInverseFeed"));
    }

    let mut end = state.position;
    let start_known = state.position_known.iter().all(|known| *known);
    if !machine {
        state.work_systems_used[state.work] = true;
    }
    for (axis, letter) in b"XYZ".iter().copied().enumerate() {
        if let Some(word) = block.address(letter) {
            if !state.absolute && !state.position_known[axis] {
                continue;
            }
            let base = if !state.absolute {
                state.position[axis]
            } else if machine {
                0.0
            } else {
                work_offset(state, options, state.work, axis, line, word.column)?
            };
            end[axis] = word.value * state.scale + base;
            if !arc_mode {
                state.position_known[axis] = true;
            }
        }
    }
    if state.absolute && !machine && block.address(b'Z').is_some() {
        end[2] += state.length.map_or(0.0, |(_, length)| length);
    }
    if !bounded(end) {
        return Err(word_error(line, anchor, "coordinateLimit"));
    }
    if !start_known {
        if !arc_mode {
            state.position = end;
        } else if b"XYZ".iter().any(|&letter| block.address(letter).is_some()) {
            // An arc with unknown start cannot establish a reliable endpoint.
            state.position_known.fill(false);
        }
        return Ok((None, finished));
    }

    let geometry = match state.mode {
        Mode::Rapid => Geometry::Rapid,
        Mode::Linear => Geometry::Linear,
        Mode::Clockwise | Mode::Counterclockwise => {
            let offsets =
                b"IJK".map(|letter| block.address(letter).map(|word| word.value * state.scale));
            let radius = block.address(b'R').map(|word| word.value * state.scale);
            if offsets
                .iter()
                .flatten()
                .chain(radius.iter())
                .any(|value| value.abs() > MAX_MM)
            {
                return Err(word_error(line, anchor, "coordinateLimit"));
            }
            arc::geometry(
                state.position,
                end,
                state.plane,
                state.mode == Mode::Clockwise,
                offsets,
                radius,
            )
            .map_err(|error| word_error(line, anchor, error))?
        }
        Mode::Off => unreachable!("motion mode validated before geometry"),
    };
    let motion = Motion {
        source: Source {
            line,
            column: anchor.column,
            program: state.program,
            sequence,
            tool: state.tool,
        },
        start_mm: state.position,
        end_mm: end,
        geometry,
        feed: if state.mode == Mode::Rapid {
            None
        } else {
            state.feed
        },
        work_system: (!machine).then_some((state.work + 54) as u8),
        length_register: state.length.map(|(register, _)| register),
    };
    state.position = end;
    Ok((Some(motion), finished))
}

/// Returns only the verified prefix once a block becomes ambiguous or unsupported.
/// Cancellation is polled between blocks. Line and byte column are one-based.
pub fn interpret(source: &str, options: &Options, mut cancelled: impl FnMut() -> bool) -> Toolpath {
    let mut path = Toolpath {
        profile: options.profile,
        status: Status::Complete,
        motions: Vec::new(),
        diagnostic: None,
        programmed_coordinates: options.programmed_coordinates || options.quick_backplot,
        assumptions: OffsetAssumptions::default(),
    };
    let mut state = State::new(options);
    let outcome = (|| {
        if source.len() > MAX_INPUT {
            return Err(diagnostic(1, 1, "inputLimit", ""));
        }
        if options.auxiliary_m_codes.len() > 256
            || options.tool_lengths_mm.len() > 1024
            || options.macro_variables.len() > 1024
            || options
                .macro_variables
                .values()
                .any(|value| !value.is_finite())
            || options
                .tool_lengths_mm
                .values()
                .any(|length| length.abs() > MAX_MM || !length.is_finite())
            || !bounded(options.start_mm)
            || options
                .work_offsets_mm
                .iter()
                .flatten()
                .any(|point| !bounded(*point))
        {
            return Err(diagnostic(1, 1, "invalidOptions", ""));
        }
        let mut delimiter_seen = false;
        let mut body_seen = false;
        for (index, raw) in source
            .strip_prefix('\u{feff}')
            .unwrap_or(source)
            .split('\n')
            .flat_map(|raw| raw.strip_suffix('\r').unwrap_or(raw).split('\r'))
            .enumerate()
        {
            if cancelled() {
                return Ok(Status::Cancelled);
            }
            let line = index + 1;
            let words = match parse(raw, line, &options.macro_variables)? {
                Block::Empty => continue,
                Block::Delimiter => {
                    if delimiter_seen || body_seen {
                        break;
                    }
                    delimiter_seen = true;
                    continue;
                }
                Block::Words(words) => words,
            };
            body_seen = true;
            let (motion, finished) =
                apply_block(&mut state, options, line, &words, &mut path.motions)?;
            if path.motions.len() > MAX_MOTIONS {
                path.motions.truncate(MAX_MOTIONS);
                return Err(diagnostic(line, 1, "motionLimit", ""));
            }
            if let Some(motion) = motion {
                if path.motions.len() >= MAX_MOTIONS {
                    return Err(diagnostic(line, 1, "motionLimit", ""));
                }
                path.motions.push(motion);
            }
            if finished {
                break;
            }
        }
        Ok(Status::Complete)
    })();
    state.assumptions.work_system_overlap = !state.assumptions.work_systems.is_empty()
        && state
            .work_systems_used
            .into_iter()
            .filter(|used| *used)
            .count()
            > 1;
    path.assumptions = state.assumptions;
    match outcome {
        Ok(Status::Complete) if state.skipped.is_some() => {
            path.status = Status::Partial;
            path.diagnostic = state.skipped;
        }
        Ok(status) => path.status = status,
        Err(error) => {
            path.status = Status::Stopped;
            path.diagnostic = Some(error);
        }
    }
    path
}
