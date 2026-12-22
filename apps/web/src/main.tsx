import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { Crashed } from "./Crashed.tsx";
import { Gate } from "./Gate.tsx";
import { NeedsHousehold } from "./NoHousehold.tsx";
import "./tailwind.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Crashed>
      <Gate>
        {(user, joined) => (
          <NeedsHousehold key={user.id}>
            <App joined={joined} />
          </NeedsHousehold>
        )}
      </Gate>
    </Crashed>
  </StrictMode>,
);
