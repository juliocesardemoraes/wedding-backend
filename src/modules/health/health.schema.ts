import { t, type UnwrapModels } from "elysia";

export const HealthSchema = {
  Get: {
    Response: t.Object({
      ok: t.Boolean(),
      service: t.String(),
      time: t.String({ format: "date-time" }),
    }),
  },
};

export type HealthSchema = UnwrapModels<typeof HealthSchema>;
