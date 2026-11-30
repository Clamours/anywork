import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./styles.css";
import { TaskPaneApp } from "./TaskPaneApp.tsx";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <TaskPaneApp />
    </StrictMode>,
  );
}
