/// <reference lib="webworker" />
// Счётчик токенов вне основного потока: кодировка o200k_base грузится только здесь (design, решение 7).
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";

self.onmessage = (e: MessageEvent<{ id: number; text: string }>) => {
  self.postMessage({ id: e.data.id, count: countTokens(e.data.text) });
};
