/// <reference lib="webworker" />
// Off-main-thread token counter: o200k_base encoding is loaded only here (design, decision 7).
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";

self.onmessage = (e: MessageEvent<{ id: number; text: string }>) => {
  self.postMessage({ id: e.data.id, count: countTokens(e.data.text) });
};
