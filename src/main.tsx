import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { LiveDataProvider } from "./live";
import "./styles.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("ReelMind could not find its root element");
}

createRoot(container).render(
  <StrictMode>
    <LiveDataProvider>
      <App />
    </LiveDataProvider>
  </StrictMode>,
);
