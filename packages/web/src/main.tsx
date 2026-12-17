import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "@fontsource-variable/geologica";
import "@fontsource-variable/victor-mono";
import "./styles/base.css";
import "./styles/switchboard.css";
import "./styles/site.css";
import "./styles/landing.css";
import "./styles/app.css";
import "./styles/pages.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
