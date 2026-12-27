import { mergeStep, type AssemblyOptions } from "./merge-step";

self.onmessage = ({ data }: MessageEvent<{ sources: Uint8Array[]; options?: AssemblyOptions }>) => {
  try {
    const bytes = mergeStep(data.sources, data.options);
    self.postMessage({ bytes }, { transfer: [bytes.buffer] });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "Không tạo được STEP." });
  }
};
