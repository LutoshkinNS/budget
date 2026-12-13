import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { initializeAuthDiagnosticJournal } from "@/common/api/diagnostics/auth-diagnostic-journal.ts";

import App from "./app.tsx";

import "./styles/index.css";

initializeAuthDiagnosticJournal();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
