use crate::Diagnostic;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Word {
    pub address: u8,
    pub value: f64,
    pub column: usize,
}

pub(crate) enum Block {
    Empty,
    Delimiter,
    Words(Vec<Word>),
}

pub(crate) fn parse(
    text: &str,
    line: usize,
    variables: &std::collections::BTreeMap<u32, f64>,
) -> Result<Block, Diagnostic> {
    let bytes = text.as_bytes();
    let mut words = Vec::new();
    let mut i = 0;
    let mut delimiter = false;
    let error = |column, code, detail| Diagnostic {
        line,
        column,
        code,
        detail,
    };
    while let Some(&byte) = bytes.get(i) {
        let column = i + 1;
        match byte {
            b' ' | b'\t' => i += 1,
            b';' => break,
            b'(' => {
                i += 1;
                while let Some(&next) = bytes.get(i) {
                    if matches!(next, b'(' | b')') {
                        break;
                    }
                    i += 1;
                }
                if bytes.get(i) != Some(&b')') {
                    return Err(error(column, "invalidComment", String::new()));
                }
                i += 1;
            }
            b'%' if words.is_empty() && !delimiter => {
                delimiter = true;
                i += 1;
            }
            byte if byte.is_ascii_alphabetic() && !delimiter => {
                let address = byte.to_ascii_uppercase();
                i += 1;
                while matches!(bytes.get(i), Some(b' ' | b'\t')) {
                    i += 1;
                }
                let begin = i;
                if matches!(bytes.get(i), Some(b'+' | b'-')) {
                    i += 1;
                }
                if bytes.get(i) == Some(&b'#') && b"XYZIJKRFS".contains(&address) {
                    let sign = if bytes.get(begin) == Some(&b'-') {
                        -1.0
                    } else {
                        1.0
                    };
                    i += 1;
                    let variable = i;
                    while matches!(bytes.get(i), Some(b'0'..=b'9')) {
                        i += 1;
                    }
                    let key = &text[variable..i];
                    if key.is_empty() {
                        return Err(error(
                            column,
                            "invalidNumber",
                            char::from(address).to_string(),
                        ));
                    }
                    let value = key
                        .parse::<u32>()
                        .ok()
                        .and_then(|key| variables.get(&key))
                        .copied()
                        .ok_or_else(|| error(column, "undefinedMacro", format!("#{key}")))?;
                    words.push(Word {
                        address,
                        value: value * sign,
                        column,
                    });
                    if words.len() > 128 {
                        return Err(error(column, "blockLimit", String::new()));
                    }
                    continue;
                }
                while matches!(bytes.get(i), Some(b'0'..=b'9')) {
                    i += 1;
                }
                if bytes.get(i) == Some(&b'.') {
                    i += 1;
                    while matches!(bytes.get(i), Some(b'0'..=b'9')) {
                        i += 1;
                    }
                }
                let value = text[begin..i]
                    .parse::<f64>()
                    .ok()
                    .filter(|value| value.is_finite())
                    .ok_or_else(|| {
                        error(column, "invalidNumber", char::from(address).to_string())
                    })?;
                words.push(Word {
                    address,
                    value,
                    column,
                });
                if words.len() > 128 {
                    return Err(error(column, "blockLimit", String::new()));
                }
            }
            _ => {
                return Err(error(
                    column,
                    "unsupportedSyntax",
                    text[i..].chars().next().unwrap_or_default().to_string(),
                ))
            }
        }
    }
    Ok(if delimiter {
        Block::Delimiter
    } else if words.is_empty() {
        Block::Empty
    } else {
        Block::Words(words)
    })
}
