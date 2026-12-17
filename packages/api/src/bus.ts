// In-process event bus feeding the SSE streams.

import { EventEmitter } from "node:events";

export type BusEvent =
  | { type: "payment"; data: unknown }
  | { type: "job"; data: unknown }
  | { type: "subscription"; data: unknown }
  | { type: "budget"; data: unknown }
  | { type: "credits"; data: unknown };

class Bus extends EventEmitter {
  publish(ev: BusEvent): void {
    this.emit("event", ev);
  }
  subscribe(fn: (ev: BusEvent) => void): () => void {
    this.on("event", fn);
    return () => this.off("event", fn);
  }
}

export const bus = new Bus();
bus.setMaxListeners(500);
