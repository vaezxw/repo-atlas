import { computeLayeredLayout } from "./elkEngine";
import type { LayoutRequest, LayoutWorkerResponse } from "./elkTypes";

self.onmessage = async (event: MessageEvent<LayoutRequest>) => {
  const req = event.data;
  try {
    const result = await computeLayeredLayout(req);
    const response: LayoutWorkerResponse = {
      requestId: req.requestId,
      ok: true,
      result,
    };
    self.postMessage(response);
  } catch (err) {
    const response: LayoutWorkerResponse = {
      requestId: req.requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
