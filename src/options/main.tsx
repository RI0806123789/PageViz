import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../ui/ui.css";
import { Options } from "./Options";

const container = document.getElementById("root");
if (!container) throw new Error("#root が見つかりません。");

createRoot(container).render(
  <StrictMode>
    <Options />
  </StrictMode>,
);
