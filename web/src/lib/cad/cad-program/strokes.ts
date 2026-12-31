import { z } from "zod";

export const fields=z.record(z.string(),z.unknown());
// Match session/compiler/program.rs. Only missing fields get defaults, then projectSchema checks types.
export const strokeDefaults=(s:Record<string,unknown>)=>({construction:false,sides:6,width:1,sweep:90,...s});
