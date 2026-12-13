import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { installErrorMonitoring } from "./lib/monitor.ts";
import { trackSessionStart } from "./lib/analytics.ts";

installErrorMonitoring();
trackSessionStart();
import "./fonts.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
