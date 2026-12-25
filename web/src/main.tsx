import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { MeridianProvider } from "./context/MeridianContext";
import App from "./App";
import "./index.css";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root mount element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <BrowserRouter>
      <MeridianProvider>
        <App />
      </MeridianProvider>
    </BrowserRouter>
  </StrictMode>
);
