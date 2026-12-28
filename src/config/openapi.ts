import { Elysia } from "elysia";
import { openapi } from "@elysia/openapi";
import { env } from "./env";

// Served at /api/docs (the app prefix applies). Off by default in production.
export const openapiPlugin = env.OPENAPI
  ? openapi({
      path: "/docs",
      documentation: {
        info: { title: "Mr.Cook Produção API", version: "2.0.0" },
        components: {
          securitySchemes: {
            bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
          },
        },
      },
    })
  : new Elysia({ name: "openapi-disabled" });
