import { serve } from "@hono/node-server";
import { createMockSimplefin } from "./app.ts";

const port = Number(process.env.PORT ?? 8787);
const autoAdvance = process.env.MOCK_AUTO_ADVANCE === "1";
const { app } = createMockSimplefin({ autoAdvance });

serve({ fetch: app.fetch, port }, () => {
  console.log(`Mock SimpleFIN listening on http://localhost:${port}`);
  console.log(`Scenarios and setup tokens: http://localhost:${port}/`);
  if (autoAdvance) console.log("Auto-advance is on: each accounts fetch moves that scenario one day forward.");
});
