import { createRoot } from "react-dom/client";
import { Workspace } from "./app/Workspace";
import "./styles/graphite.css";
import "./styles/themes.css";

createRoot(document.getElementById("root")!).render(<Workspace />);
