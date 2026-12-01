import { config } from "../config.js";
import { HttpDispatch } from "./http.js";
import { MockDispatch } from "./mock.js";
import type { DispatchAdapter } from "./types.js";

export const dispatch: DispatchAdapter = config.dispatch.adapter === "http" ? new HttpDispatch() : new MockDispatch();
export * from "./types.js";
