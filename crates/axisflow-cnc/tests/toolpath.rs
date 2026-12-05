use axisflow_cnc::{
    interpret, Feed, Geometry, Options, Plane, Point, Profile, SampleError, Status,
};
use std::f64::consts::{FRAC_PI_2, PI, TAU};

fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-8,
        "expected {expected}, got {actual}"
    );
}

fn point(actual: Point, expected: Point) {
    for (actual, expected) in actual.into_iter().zip(expected) {
        close(actual, expected);
    }
}

#[test]
fn modal_fixture_preserves_units_origins_tool_and_source_for_both_profiles() {
    for profile in [Profile::Haas, Profile::Fanuc] {
        let mut options = Options {
            profile,
            ..Options::default()
        };
        options.work_offsets_mm[0] = Some([100.0, 50.0, 0.0]);
        options.work_offsets_mm[1] = Some([200.0, 70.0, 8.0]);
        let result = interpret(include_str!("fixtures/modal.nc"), &options, || false);
        assert_eq!(result.status, Status::Complete, "{:?}", result.diagnostic);
        let moves = result.motions;
        assert_eq!(moves.len(), 6);
        point(moves[0].end_mm, [110.0, 55.0, 3.0]);
        point(moves[1].end_mm, [112.0, 55.0, 3.0]);
        point(moves[2].end_mm, [112.0, 53.0, 3.0]);
        point(moves[3].end_mm, [124.7, 53.0, 3.0]);
        point(moves[4].end_mm, [201.0, 53.0, 8.0]);
        point(moves[5].end_mm, [201.0, 53.0, 25.0]);
        assert_eq!(moves[0].source.line, 5);
        assert_eq!(moves[0].source.column, 9);
        assert_eq!(moves[0].source.program, Some(1000));
        assert_eq!(moves[0].source.sequence, Some(20));
        assert_eq!(moves[0].source.tool, Some(7));
        assert_eq!(moves[3].feed, Some(Feed::MillimetresPerMinute(50.8)));
        assert_eq!(moves[4].feed, moves[3].feed);
        assert_eq!(moves[4].work_system, Some(55));
        assert_eq!(moves[5].work_system, None);
    }
}

#[test]
fn all_six_work_offsets_select_the_expected_origin() {
    let options = Options {
        work_offsets_mm: std::array::from_fn(|index| Some([10.0 * index as f64, 0.0, 0.0])),
        ..Options::default()
    };
    let result = interpret(
        "G54 G0 X1\nG55 X1\nG56 X1\nG57 X1\nG58 X1\nG59 X1",
        &options,
        || false,
    );
    assert_eq!(result.status, Status::Complete);
    for (index, motion) in result.motions.iter().enumerate() {
        close(motion.end_mm[0], 10.0 * index as f64 + 1.0);
    }
    assert_eq!(result.motions.len(), 6);
}

fn quick_options() -> Options {
    Options {
        quick_backplot: true,
        profile: Profile::Generic,
        work_offsets_mm: [None; 6],
        ..Options::default()
    }
}

#[test]
fn quick_uses_programmed_tip_and_common_zero_without_h_or_d_tables() {
    let source = "G21 G90 G17 G54 G0 X10 Y0\nG43 H1 Z100.\nG55 G0 X10 Y0 Z0\nG41 D2 G3 X0 Y10 I-10\nG40 G49 G91 G1 Z-1";
    let path = interpret(source, &quick_options(), || false);
    assert_eq!(path.status, Status::Complete, "{:?}", path.diagnostic);
    point(path.motions[1].end_mm, [10.0, 0.0, 100.0]);
    assert_eq!(path.motions[1].length_register, Some(1));
    point(path.motions[2].end_mm, [10.0, 0.0, 0.0]);
    assert!(matches!(path.motions[3].geometry, Geometry::Arc { .. }));
    point(path.motions[4].end_mm, [0.0, 10.0, -1.0]);
    assert!(path.assumptions.work_system_overlap);
    assert!(path.assumptions.cutter_compensation);
    assert!(path.assumptions.length_registers.is_empty());
}

#[test]
fn quick_does_not_connect_across_unknown_g53_and_resumes_at_a_known_anchor() {
    let source = "G0 X2 Y3 Z4\nG53 G0 Z0\nG91 G0 X1\nG90 G0 X7 Z8\nG1 X9";
    let path = interpret(source, &quick_options(), || false);
    assert_eq!(path.status, Status::Partial);
    assert_eq!(path.diagnostic.unwrap().line, 2);
    assert_eq!(path.motions.len(), 2);
    assert_eq!(path.motions[0].source.line, 1);
    assert_eq!(path.motions[1].source.line, 5);
    point(path.motions[1].start_mm, [7.0, 3.0, 8.0]);
    point(path.motions[1].end_mm, [9.0, 3.0, 8.0]);
}

#[test]
fn quick_continues_next_operation_after_g28_and_plots_modal_g81_holes() {
    let source = "G90 G17 G54 G0 X1 Y2 Z20\nG1 Z1 F100\nG91 G28 Z0 M09\nM1\nN2\nT2 M6\nG90 G55 G0 X10 Y5\nG43 H2 Z20\nG98 G81 R3 Z-5 F50\nG99 Y10\nG80\nG0 Z20";
    let path = interpret(source, &quick_options(), || false);
    assert_eq!(path.status, Status::Partial);
    assert_eq!(path.diagnostic.unwrap().detail, "G28");
    assert!(path
        .motions
        .iter()
        .all(|motion| motion.source.line != 3 && motion.source.line != 8));
    let hole: Vec<_> = path
        .motions
        .iter()
        .filter(|motion| motion.source.line == 9)
        .collect();
    assert_eq!(hole.len(), 3);
    assert_eq!(hole[0].geometry, Geometry::Rapid);
    point(hole[0].end_mm, [10.0, 5.0, 3.0]);
    assert_eq!(hole[1].geometry, Geometry::Linear);
    point(hole[1].end_mm, [10.0, 5.0, -5.0]);
    assert_eq!(hole[1].source.tool, Some(2));
    point(hole[2].end_mm, [10.0, 5.0, 20.0]);
    let second: Vec<_> = path
        .motions
        .iter()
        .filter(|motion| motion.source.line == 10)
        .collect();
    assert_eq!(second.len(), 4);
    point(second[2].end_mm, [10.0, 10.0, -5.0]);
    point(second[3].end_mm, [10.0, 10.0, 3.0]);
    assert_eq!(path.motions.last().unwrap().source.line, 12);
}

#[test]
fn quick_preserves_prefix_without_guessing_macros_or_transformations() {
    for (block, expected) in [
        ("G1 X#120", "undefinedMacro"),
        ("G68 X0 Y0 R15", "unsupportedGCode"),
    ] {
        let source = format!("G0 X5\n{block}\nG0 X99");
        let path = interpret(&source, &quick_options(), || false);
        assert_eq!(path.status, Status::Stopped);
        assert_eq!(path.motions.len(), 1);
        assert_eq!(path.diagnostic.unwrap().code, expected);
    }
    let advanced = Options {
        macro_variables: [(120, 25.0)].into(),
        ..Options::default()
    };
    let path = interpret("G1 X#120", &advanced, || false);
    assert_eq!(path.status, Status::Complete);
    point(path.motions[0].end_mm, [25.0, 0.0, 0.0]);
}

#[test]
fn reads_g10_in_order_and_keeps_unwritten_axes_unknown() {
    let source = "G90 G10 L2 P2 X40 Z16.4\nG90 G10 L10 P1 R125.4\nG55 G0 X2 Y3\nG43 H1 Z100\nG91 G10 L2 P2 X10\nG90 G0 X2";
    for profile in [Profile::Haas, Profile::Fanuc, Profile::SinumerikIso] {
        let options = Options {
            profile,
            automatic_preview: true,
            work_offsets_mm: [None; 6],
            ..Options::default()
        };
        let path = interpret(source, &options, || false);
        assert_eq!(path.status, Status::Complete, "{:?}", path.diagnostic);
        assert_eq!(path.motions.len(), 3);
        point(path.motions[0].end_mm, [42.0, 3.0, 0.0]);
        point(path.motions[1].end_mm, [42.0, 3.0, 241.8]);
        point(path.motions[2].end_mm, [52.0, 3.0, 241.8]);
        assert_eq!(
            path.assumptions
                .work_systems
                .into_iter()
                .collect::<Vec<_>>(),
            vec![55]
        );
        assert!(path.assumptions.length_registers.is_empty());
    }
}

#[test]
fn missing_h_and_work_zero_are_reported_in_automatic_preview() {
    let options = Options {
        automatic_preview: true,
        work_offsets_mm: [None; 6],
        ..Options::default()
    };
    let source = "G54 G0 X-49.5 Y-64.5\nG43 H1 Z100.\nG55 G0 X3\nG53 G0 Z0";
    let path = interpret(source, &options, || false);
    assert_eq!(path.status, Status::Complete, "{:?}", path.diagnostic);
    point(path.motions[1].end_mm, [-49.5, -64.5, 100.0]);
    assert_eq!(
        path.assumptions
            .work_systems
            .into_iter()
            .collect::<Vec<_>>(),
        vec![54, 55]
    );
    assert_eq!(
        path.assumptions
            .length_registers
            .into_iter()
            .collect::<Vec<_>>(),
        vec![1]
    );
}

#[test]
fn unsupported_writes_stop_and_later_g10_never_changes_the_prefix() {
    let options = Options {
        automatic_preview: true,
        work_offsets_mm: [None; 6],
        ..Options::default()
    };
    let path = interpret(
        "G55 G0 X1\nG90 G10 L2 P2 X20\nG0 X1\nG10 L20 P2 X7\nX2",
        &options,
        || false,
    );
    assert_eq!(path.status, Status::Stopped);
    assert_eq!(path.motions.len(), 2);
    assert_eq!(path.motions[0].end_mm[0], 1.0);
    assert_eq!(path.motions[1].end_mm[0], 21.0);
    assert_eq!(path.diagnostic.unwrap().code, "invalidOffsetWrite");
}

#[test]
fn counterclockwise_quarter_arcs_follow_right_handed_plane_order_in_all_planes() {
    let examples = [
        (
            "G17 G0 X10\nG3 X0 Y10 I-10",
            Plane::Xy,
            [0.0, 10.0, 0.0],
            [1.0, 1.0, 0.0],
        ),
        (
            "G18 G0 Z10\nG3 Z0 X10 K-10",
            Plane::Zx,
            [10.0, 0.0, 0.0],
            [1.0, 0.0, 1.0],
        ),
        (
            "G19 G0 Y10\nG3 Y0 Z10 J-10",
            Plane::Yz,
            [0.0, 0.0, 10.0],
            [0.0, 1.0, 1.0],
        ),
    ];
    for (source, expected_plane, end, diagonal) in examples {
        let result = interpret(source, &Options::default(), || false);
        assert_eq!(result.status, Status::Complete, "{:?}", result.diagnostic);
        let motion = &result.motions[1];
        let Geometry::Arc {
            plane,
            center_mm,
            sweep_rad,
        } = motion.geometry
        else {
            panic!("expected arc");
        };
        assert_eq!(plane, expected_plane);
        point(center_mm, [0.0; 3]);
        point(motion.end_mm, end);
        close(sweep_rad, FRAC_PI_2);
        let points = motion.sample(1.0, 100).unwrap();
        point(points[1], diagonal.map(|value| value * 5.0 * 2.0f64.sqrt()));
        assert_eq!(points[2], end);
    }
}

#[test]
fn radius_sign_selects_minor_or_major_sweep_in_both_directions() {
    for (source, expected_sweep) in [
        ("G3 X10 Y10 R10", FRAC_PI_2),
        ("G3 X10 Y10 R-10", 3.0 * FRAC_PI_2),
        ("G2 X10 Y10 R10", -FRAC_PI_2),
        ("G2 X10 Y10 R-10", -3.0 * FRAC_PI_2),
        ("G2 X20 R10", -PI),
    ] {
        let result = interpret(source, &Options::default(), || false);
        let Geometry::Arc { sweep_rad, .. } = result.motions[0].geometry else {
            panic!("expected arc");
        };
        close(sweep_rad, expected_sweep);
    }
}

#[test]
fn incremental_inch_helix_has_a_complete_turn_and_linear_axial_interpolation() {
    let result = interpret("G20 G91 G0 X1\nG2 I-1 Z.5", &Options::default(), || false);
    let motion = &result.motions[1];
    let Geometry::Arc {
        center_mm,
        sweep_rad,
        ..
    } = motion.geometry
    else {
        panic!("expected arc");
    };
    point(center_mm, [0.0; 3]);
    close(sweep_rad, -TAU);
    point(motion.end_mm, [25.4, 0.0, 12.7]);
    let points = motion.sample(8.0, 4).unwrap();
    point(points[2], [-25.4, 0.0, 6.35]);
    assert_eq!(motion.sample(0.001, 4), Err(SampleError::SegmentLimit));
    assert_eq!(motion.sample(0.0, 4), Err(SampleError::InvalidTolerance));
}

#[test]
fn feed_modes_and_cancellation_codes_are_modal() {
    let source = "G93 G1 X1 F2\nG4 P1\nG0 X2\nG94 G1 X3 F120\nG80\nX4";
    let result = interpret(source, &Options::default(), || false);
    assert_eq!(result.motions.len(), 3);
    assert_eq!(result.motions[0].feed, Some(Feed::InverseMinutes(2.0)));
    assert_eq!(result.motions[1].feed, None);
    assert_eq!(
        result.motions[2].feed,
        Some(Feed::MillimetresPerMinute(120.0))
    );
    assert_eq!(result.diagnostic.unwrap().code, "missingMotionMode");
    let missing_feed = interpret("G93 G1 X1 F2\nX2", &Options::default(), || false);
    assert_eq!(missing_feed.diagnostic.unwrap().code, "missingInverseFeed");
}

#[test]
fn ambiguous_geometry_and_syntax_stop_without_fabricating_later_moves() {
    for (block, expected) in [
        ("G43 H1 Z0", "missingToolLength"),
        ("G91 B2", "rotaryAxis"),
        ("G1 X#", "invalidNumber"),
        ("G90 G91 G0 X2", "conflictingWords"),
        ("G55 G1 X2", "missingWorkOffset"),
        ("G2 X10 R2", "invalidArcRadius"),
        ("G2 X10 I1", "invalidArcRadius"),
        ("G3 X2 I1 R1", "invalidArcWords"),
        ("G3 X2 K1", "invalidArcWords"),
        ("G2 R10", "invalidArcRadius"),
        ("G91 G53 G0 X1", "invalidMachineMove"),
        ("G1 X1 (unclosed", "invalidComment"),
        ("/ G0 X1", "unsupportedSyntax"),
    ] {
        let source = format!("G0 X1\n{block}\nG0 X99");
        let result = interpret(&source, &Options::default(), || false);
        assert_eq!(result.status, Status::Stopped, "{source}");
        assert_eq!(result.motions.len(), 1, "{source}");
        let error = result.diagnostic.unwrap();
        assert_eq!(error.line, 2, "{source}");
        assert_eq!(error.code, expected, "{source}");
    }
}

#[test]
fn z_tool_compensation_uses_h_values_in_mm_and_preserves_modal_length() {
    let source =
        "G00 G90 G54 X-49.5 Y-64.5\nG43 H1 Z100.\nZ5.6\nG91 G1 Z-1\nG90 G44 H2 Z10\nG49 G0 Z20";
    for profile in [Profile::Haas, Profile::Fanuc, Profile::SinumerikIso] {
        let options = Options {
            profile,
            tool_lengths_mm: [(1, 125.4), (2, 2.0)].into(),
            ..Options::default()
        };
        let path = interpret(source, &options, || false);
        assert_eq!(path.status, Status::Complete, "{:?}", path.diagnostic);
        let ends = [0.0, 225.4, 131.0, 130.0, 8.0, 20.0];
        for (motion, expected) in path.motions.iter().zip(ends) {
            point(motion.end_mm, [-49.5, -64.5, expected]);
        }
        assert_eq!(path.motions.len(), 6);
        assert_eq!(path.motions[1].length_register, Some(1));
        assert_eq!(path.motions[4].length_register, Some(2));
        assert_eq!(path.motions[5].length_register, None);
    }
}

#[test]
fn programmed_view_is_explicit_and_does_not_invent_a_length() {
    let source = "G00 G90 G54 X-49.5 Y-64.5\nG43 H1 Z100.\nZ5.6";
    let missing = interpret(source, &Options::default(), || false);
    assert_eq!(missing.diagnostic.unwrap().detail, "H1");
    let options = Options {
        programmed_coordinates: true,
        ..Options::default()
    };
    let path = interpret(source, &options, || false);
    assert_eq!(path.status, Status::Complete);
    assert!(path.programmed_coordinates);
    point(path.motions[1].end_mm, [-49.5, -64.5, 100.0]);
    point(path.motions[2].end_mm, [-49.5, -64.5, 5.6]);
    let strict = Options {
        tool_lengths_mm: [(1, 45.0)].into(),
        ..Options::default()
    };
    let ambiguous = interpret("G43 H1 Z1\nG49", &strict, || false);
    assert_eq!(ambiguous.diagnostic.unwrap().code, "invalidLengthBlock");
}

#[test]
fn auxiliary_m31_depends_on_profile_or_explicit_configuration() {
    let source = "M31\nG0 X1\nM33\nM30";
    let haas = interpret(source, &Options::default(), || false);
    assert_eq!(haas.status, Status::Complete);
    assert_eq!(haas.motions.len(), 1);
    for profile in [Profile::Fanuc, Profile::SinumerikIso] {
        let options = Options {
            profile,
            ..Options::default()
        };
        let unknown = interpret(source, &options, || false);
        assert_eq!(unknown.diagnostic.unwrap().detail, "M31");
        let configured = Options {
            auxiliary_m_codes: vec![31, 33, 98],
            ..options
        };
        assert_eq!(
            interpret(source, &configured, || false).status,
            Status::Complete
        );
        assert_eq!(
            interpret("M98", &configured, || false).status,
            Status::Stopped
        );
    }
}

#[test]
fn sinumerik_iso_does_not_interpret_native_language_as_iso() {
    let options = Options {
        profile: Profile::SinumerikIso,
        ..Options::default()
    };
    let path = interpret("N10 G291\nG0 X2\nG290\nG0 X9", &options, || false);
    assert_eq!(path.motions.len(), 1);
    assert_eq!(path.diagnostic.unwrap().detail, "G290");
    let mixed = interpret("G291 G0 X2", &options, || false);
    assert_eq!(mixed.diagnostic.unwrap().code, "invalidIsoSwitch");
    let auxiliaries = interpret("M3 M8\nG1 X1 F100\nM5 M9 M30", &options, || false);
    assert_eq!(auxiliaries.status, Status::Complete);
    let conflicting = interpret("M3 M4", &options, || false);
    assert_eq!(conflicting.diagnostic.unwrap().code, "conflictingWords");
}

#[test]
fn profile_reports_haas_local_calls_separately() {
    let source = "G0 X1\nM97 P20\nG0 X9";
    let haas = interpret(source, &Options::default(), || false);
    let fanuc = interpret(
        source,
        &Options {
            profile: Profile::Fanuc,
            ..Options::default()
        },
        || false,
    );
    assert_eq!(haas.diagnostic.unwrap().code, "unsupportedSubprogram");
    assert_eq!(fanuc.diagnostic.unwrap().code, "unsupportedMCode");
}

#[test]
fn cancellation_end_and_line_endings_preserve_the_prefix() {
    let source = "\u{feff}%\r\n(Фрезеровка)\rg0x1\rg1x2;ok\r\nM30\nG0X99";
    let result = interpret(source, &Options::default(), || false);
    assert_eq!(result.status, Status::Complete);
    assert_eq!(result.motions.len(), 2);
    assert_eq!(result.motions[0].source.line, 3);
    assert_eq!(result.motions[1].source.line, 4);
    let mut checks = 0;
    let cancelled = interpret("G0 X1\nX2\nX3", &Options::default(), || {
        checks += 1;
        checks == 3
    });
    assert_eq!(cancelled.status, Status::Cancelled);
    assert_eq!(cancelled.motions.len(), 2);
    assert!(cancelled.diagnostic.is_none());
}
