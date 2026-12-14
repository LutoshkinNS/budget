import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { initializeAuthDiagnosticJournal } from "@/common/api/diagnostics/auth-diagnostic-journal.ts";
import { isAuthDiagnosticsEnabled } from "@/common/api/diagnostics/auth-diagnostics-config.ts";

import App from "./app.tsx";

import "./styles/index.css";

if (isAuthDiagnosticsEnabled()) initializeAuthDiagnosticJournal();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
