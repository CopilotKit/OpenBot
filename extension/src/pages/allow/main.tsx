import { createRoot } from "react-dom/client";
import "../ui/styles.css";
import { SecurityFloorGate } from "../ui/security-floor";
import { AllowPage } from "./allow-page";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(
  <SecurityFloorGate width="prose">
    <AllowPage />
  </SecurityFloorGate>,
);
