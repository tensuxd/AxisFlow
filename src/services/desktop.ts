import { invoke } from "@tauri-apps/api/core";
import type { OpenEncoding } from "../features/editor/model";
import type { Language } from "../locales/locale";
import type { MotionColors, Theme } from "../styles/themes";

export interface Settings {
  version: 1;
  compact: boolean;
  sidebar: boolean;
  editorFontSize: number;
  openEncoding: OpenEncoding | null;
  language: Language;
  theme: Theme;
  motionColors: MotionColors | null;
}

export interface Diagnostics {
  version: string;
  os: string;
  arch: string;
  logPath: string;
}

export const desktop = {
  settings: () => invoke<Settings>("load_settings"),
  save: (settings: Settings) => invoke<void>("save_settings", { settings }),
  diagnostics: () => invoke<Diagnostics>("diagnostics"),
};
