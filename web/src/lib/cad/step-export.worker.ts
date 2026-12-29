import { prepareStep, type AssemblyOptions } from "./merge-step";

self.onmessage = async ({ data }: MessageEvent<{ sources: Uint8Array[]; options?: AssemblyOptions }>) => {
  try {
    const response=await fetch("/api/cad/export-step",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify(prepareStep(data.sources,data.options))});
    if(!response.ok)throw Error("Không tạo được STEP ("+response.status+").");
    const bytes=new Uint8Array(await response.arrayBuffer());
    self.postMessage({ bytes }, { transfer: [bytes.buffer] });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "Không tạo được STEP." });
  }
};
