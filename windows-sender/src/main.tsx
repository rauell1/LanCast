import React from "react";
import ReactDOM from "react-dom/client";
import { ensureWebBridge } from "./webBridge";
import App from "./App";
import "./styles.css";

ensureWebBridge();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
