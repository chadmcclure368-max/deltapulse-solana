import { Buffer } from "buffer";

const g = globalThis as Record<string, unknown>;
if (typeof g.Buffer === "undefined") {
  g.Buffer = Buffer;
}
if (typeof g.process === "undefined") {
  g.process = { env: {} };
}
