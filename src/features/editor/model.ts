import { invoke } from "@tauri-apps/api/core";
import type { DisplayOffsets } from "./plotLayout";
import type { ProgramToolDimensions } from "./programTools";

export type Encoding = "utf8" | "utf8Bom" | "windows1251" | "windows1252";
export type OpenEncoding = Exclude<Encoding, "utf8Bom">;
export const openEncodings: OpenEncoding[] = ["utf8", "windows1251", "windows1252"];
export type Endings = "lf" | "crLf" | "cr" | "mixed";
export interface Format { encoding: Encoding; endings: Endings }
export interface DocumentData { id: string; title: string; text: string; format: Format }
export interface Draft extends DocumentData {
  dirty: boolean;
  cursor: number;
  plotOffsetsMm?: DisplayOffsets;
  toolDimensions?: ProgramToolDimensions;
}
export interface WorkspaceLayout {
  outlineCollapsed: boolean;
  backplotOpen: boolean;
  editorShare: number;
  diagnosticsOpen: boolean;
  showRapid: boolean;
  showOriginAxes: boolean;
  displayOffsetsOpen: boolean;
  machineDataOpen: boolean;
}
export const defaultLayout: WorkspaceLayout = {
  outlineCollapsed: false, backplotOpen: true, editorShare: 58, diagnosticsOpen: true,
  showRapid: true, showOriginAxes: true, displayOffsetsOpen: false, machineDataOpen: false,
};
export interface Session { activeId: string | null; drafts: Draft[]; workspaceLayout?: WorkspaceLayout }

export const files = {
  open: (id: string, encoding: Encoding | null) => invoke<DocumentData | null>("open_document", { id, encoding }),
  save: (draft: Draft, saveAs: boolean) => invoke<DocumentData | null>("save_document", { draft, saveAs }),
  close: (id: string) => invoke<void>("close_document", { id }),
  restore: () => invoke<Session | null>("load_session"),
  persist: (session: Session) => invoke<void>("save_session", { session }),
};
