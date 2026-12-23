import { expect, it } from "vitest";
import { MOVE_REFUSALS as web } from "../apps/web/src/api.ts";
import { MOVE_REFUSALS as core } from "../packages/core/src/index.ts";

it("the screen gives the core's reasons for a row that stays", () => {
  expect(web).toEqual(core);
});
