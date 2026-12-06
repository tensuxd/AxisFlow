use crate::documents::Encoding;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    path::PathBuf,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    version: u8,
    pub compact: bool,
    pub sidebar: bool,
    #[serde(default = "default_editor_font_size")]
    pub editor_font_size: u8,
    #[serde(default)]
    pub open_encoding: Option<Encoding>,
    #[serde(default)]
    language: Language,
    #[serde(default)]
    theme: Theme,
    #[serde(default)]
    motion_colors: Option<MotionColors>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct MotionColors {
    g: String,
    m: String,
    rapid: String,
    cut: String,
}

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Language {
    #[default]
    Ru,
    Uk,
    En,
}

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Theme {
    #[default]
    Graphite,
    #[serde(rename = "dark-2026")]
    Dark2026,
    Abyss,
    VisualStudioDark,
    DarkModern,
    DarkPlus,
    KimbieDark,
    Monokai,
    MonokaiDimmed,
    Red,
    SolarizedDark,
    TomorrowNightBlue,
    LightModern,
    LightPlus,
    SolarizedLight,
}

fn default_editor_font_size() -> u8 {
    14
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: 1,
            compact: false,
            sidebar: true,
            editor_font_size: default_editor_font_size(),
            open_encoding: None,
            language: Language::default(),
            theme: Theme::default(),
            motion_colors: None,
        }
    }
}

pub struct SettingsStore {
    directory: PathBuf,
    writes: Mutex<()>,
}

impl SettingsStore {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            writes: Mutex::new(()),
        }
    }

    pub fn load(&self) -> io::Result<Settings> {
        let result = self.read();
        if result.is_err() {
            self.log("ERROR settings load failed");
        }
        result
    }

    fn read(&self) -> io::Result<Settings> {
        let file = match fs::File::open(self.directory.join("settings.json")) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Settings::default()),
            Err(error) => return Err(error),
        };
        let mut bytes = Vec::new();
        file.take(4097).read_to_end(&mut bytes)?;
        if bytes.len() > 4096 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Settings file exceeds 4 KiB",
            ));
        }
        let settings: Settings = serde_json::from_slice(&bytes)?;
        settings.validate()?;
        Ok(settings)
    }

    pub fn save(&self, settings: &Settings) -> io::Result<()> {
        settings.validate()?;
        let _guard = self
            .writes
            .lock()
            .map_err(|_| io::Error::other("Settings lock poisoned"))?;
        fs::create_dir_all(&self.directory)?;
        let mut temporary = tempfile::NamedTempFile::new_in(&self.directory)?;
        serde_json::to_writer_pretty(&mut temporary, settings)?;
        temporary.as_file().sync_all()?;
        temporary.persist(self.directory.join("settings.json"))?;
        Ok(())
    }

    pub fn log_path(&self) -> PathBuf {
        self.directory.join("axisflow.log")
    }

    pub fn log(&self, message: &str) {
        let result = (|| -> io::Result<()> {
            fs::create_dir_all(&self.directory)?;
            let mut file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.log_path())?;
            let timestamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            writeln!(file, "{timestamp} {message}")
        })();
        if let Err(error) = result {
            eprintln!("AxisFlow log: {error}");
        }
    }
}

impl Settings {
    fn validate(&self) -> io::Result<()> {
        if self.version != 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Unsupported settings version",
            ));
        }
        if ![12, 13, 14, 15, 16, 18, 20, 22].contains(&self.editor_font_size) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid editor font size",
            ));
        }
        if let Some(colors) = &self.motion_colors {
            for value in [&colors.g, &colors.m, &colors.rapid, &colors.cut] {
                if value.len() != 7
                    || !value.starts_with('#')
                    || !value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
                {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "Invalid motion color",
                    ));
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_settings_get_default_editor_font_size() {
        let settings: Settings =
            serde_json::from_str(r#"{"version":1,"compact":true,"sidebar":false}"#).unwrap();
        assert_eq!(settings.editor_font_size, 14);
        assert_eq!(settings.open_encoding, None);
        assert_eq!(settings.language, Language::Ru);
        assert_eq!(settings.theme, Theme::Graphite);
        assert!(settings.compact);
        settings.validate().unwrap();
    }

    #[test]
    fn defaults_then_replaces_existing_settings() {
        let folder = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(folder.path().to_owned());
        assert_eq!(store.load().unwrap(), Settings::default());
        store.save(&Settings::default()).unwrap();
        let settings = Settings {
            compact: true,
            sidebar: false,
            open_encoding: Some(Encoding::Windows1251),
            language: Language::Uk,
            theme: Theme::TomorrowNightBlue,
            motion_colors: Some(MotionColors {
                g: "#123456".into(),
                m: "#654321".into(),
                rapid: "#abcdef".into(),
                cut: "#fedcba".into(),
            }),
            ..Settings::default()
        };
        store.save(&settings).unwrap();
        assert_eq!(store.load().unwrap(), settings);
    }

    #[test]
    fn rejects_unknown_version_without_replacing_settings() {
        let folder = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(folder.path().to_owned());
        store.save(&Settings::default()).unwrap();
        assert!(store
            .save(&Settings {
                version: 2,
                ..Settings::default()
            })
            .is_err());
        assert_eq!(store.load().unwrap(), Settings::default());
    }

    #[test]
    fn reports_malformed_settings_and_preserves_bytes() {
        let folder = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(folder.path().to_owned());
        let path = folder.path().join("settings.json");
        fs::write(&path, b"{").unwrap();
        assert!(store.load().is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{");
    }
}
