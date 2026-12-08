import { z } from "zod";

export const SystemMemorySchema = z.object({
  used_bytes: z.number().int().nonnegative(),
  total_bytes: z.number().int().nonnegative(),
});
