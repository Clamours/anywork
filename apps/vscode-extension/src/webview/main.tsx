import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { AnyWorkApp } from "./components/AnyWorkApp.tsx";
import "./styles.css";

function syncVscodeThemeClass(): void {
  const cls = document.body.classList;
  const isDark =
    cls.contains("vscode-dark") ||
    cls.contains("vscode-high-contrast") ||
    (!cls.contains("vscode-light") &&
      !cls.contains("vscode-high-contrast-light") &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches === true);
  document.documentElement.classList.toggle("dark", isDark);
}

syncVscodeThemeClass();

const themeObserver = new MutationObserver(() => syncVscodeThemeClass());
themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <AnyWorkApp />
    </StrictMode>,
  );
}
