export const themes = {
  graphite: "Graphite",
  "dark-2026": "Dark 2026",
  abyss: "Abyss",
  "visual-studio-dark": "Dark (Visual Studio)",
  "dark-modern": "Dark Modern",
  "dark-plus": "Dark+",
  "kimbie-dark": "Kimbie Dark",
  monokai: "Monokai",
  "monokai-dimmed": "Monokai Dimmed",
  red: "Red",
  "solarized-dark": "Solarized Dark",
  "tomorrow-night-blue": "Tomorrow Night Blue",
  "light-modern": "Light Modern",
  "light-plus": "Light+",
  "solarized-light": "Solarized Light",
} as const;

export type Theme = keyof typeof themes;

export interface MotionColors {
  g: string;
  m: string;
  rapid: string;
  cut: string;
}

const motionPalettes = {
  graphite: ["#65ddba", "#86c9ff", "#e8ae5c", "#64e5ce"],
  "dark-2026": ["#88b9ff", "#d2a8ff", "#f5b07a", "#86c8ff"],
  abyss: ["#7fb7ff", "#c1a9ed", "#f6cd82", "#83d6eb"],
  "visual-studio-dark": ["#65acf0", "#dba0d6", "#e9bf7a", "#a0c995"],
  "dark-modern": ["#6eb6ff", "#e0b295", "#f0be6d", "#70c4ff"],
  "dark-plus": ["#4ec9b0", "#d2a8df", "#efa471", "#7ddcca"],
  "kimbie-dark": ["#9ccead", "#e8b1df", "#e2aa69", "#c1db8c"],
  monokai: ["#a6e22e", "#f985af", "#fdad55", "#bdea64"],
  "monokai-dimmed": ["#9ecb75", "#bea0d1", "#ebc279", "#a7cb88"],
  red: ["#ffacad", "#dcc1ff", "#ffd47e", "#ff8f9c"],
  "solarized-dark": ["#55c5c0", "#c0b4ff", "#e6c263", "#8bc4ee"],
  "tomorrow-night-blue": ["#99ffff", "#ebafff", "#ffc58f", "#b1caff"],
  "light-modern": ["#0059a8", "#782590", "#ffc36d", "#88d6ff"],
  "light-plus": ["#0046a5", "#993765", "#fdad87", "#b8e49f"],
  "solarized-light": ["#006c6a", "#563b99", "#ebbc61", "#73d4c0"],
} satisfies Record<Theme, [string, string, string, string]>;

export function themeMotionColors(theme: Theme): MotionColors {
  const [g, m, rapid, cut] = motionPalettes[theme];
  return { g, m, rapid, cut };
}
