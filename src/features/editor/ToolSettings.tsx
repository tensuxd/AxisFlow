import type { Text } from "@codemirror/state";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "../../locales/locale";
import { programTools, toolDimension, type ProgramToolDimensions } from "./programTools";

export function ToolSettings({ doc, dimensions, onSave, onClose }: {
  doc: Text;
  dimensions: ProgramToolDimensions;
  onSave: (value: ProgramToolDimensions) => void;
  onClose: () => void;
}) {
  const { text } = useLocale();
  const copy = text.toolSettings;
  const dialog = useRef<HTMLDialogElement>(null);
  const [invalid, setInvalid] = useState(false);
  const tools = useMemo(() => programTools(doc), [doc]);

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} className="tool-settings" aria-labelledby="tool-settings-title" onCancel={onClose}>
    <h2 id="tool-settings-title">{copy.title}</h2>
    <form onSubmit={(event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const next = { ...dimensions };
      for (const { position } of tools) {
        const diameterMm = toolDimension(String(values.get(`diameter-${position}`)));
        const stickoutMm = toolDimension(String(values.get(`stickout-${position}`)));
        if (Number.isNaN(diameterMm) || Number.isNaN(stickoutMm)) {
          setInvalid(true);
          const key = Number.isNaN(diameterMm) ? "diameter" : "stickout";
          event.currentTarget.querySelector<HTMLInputElement>(`[name="${key}-${position}"]`)?.focus();
          return;
        }
        if (diameterMm === undefined && stickoutMm === undefined) delete next[position];
        else next[position] = { diameterMm, stickoutMm };
      }
      onSave(next);
      onClose();
    }}>
      {tools.length ? <div className="tool-table-scroll"><table>
        <thead><tr><th>{copy.position}</th><th>{copy.name}</th><th>{copy.diameter}</th><th>{copy.stickout}</th></tr></thead>
        <tbody>{tools.map(({ position, name }) =>
          <tr key={position} data-tool={position}>
            <th scope="row">T{position}</th><td>{name || "—"}</td>
            <td><input type="text" inputMode="decimal" name={`diameter-${position}`} aria-label={`T${position} · ${copy.diameter}`}
              defaultValue={dimensions[position]?.diameterMm} /></td>
            <td><input type="text" inputMode="decimal" name={`stickout-${position}`} aria-label={`T${position} · ${copy.stickout}`}
              defaultValue={dimensions[position]?.stickoutMm} /></td>
          </tr>)}</tbody>
      </table></div> : <p>{copy.empty}</p>}
      {invalid && <p role="alert">{copy.invalid}</p>}
      <div className="tool-settings-actions">
        <button type="button" onClick={onClose}>{tools.length ? text.editorUi.cancel : text.editorUi.close}</button>
        {tools.length > 0 && <button type="submit">{text.editorUi.save}</button>}
      </div>
    </form>
  </dialog>;
}
