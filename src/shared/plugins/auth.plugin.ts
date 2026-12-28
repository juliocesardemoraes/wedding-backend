import { Elysia } from "elysia";
import { jwtPlugin } from "../../config/jwt";
import type { SessionUser } from "../../modules/auth/auth.schema";
import { authService, can } from "../../modules/auth/auth.service";
import type { PermissionKey } from "../../modules/roles/permissions.catalog";
import { Forbidden, Unauthorized } from "../errors/http-errors";

type Verifier = {
  verify(token?: string): Promise<false | Record<string, unknown>>;
};

async function authenticate(
  authorization: string | undefined,
  jwt: Verifier,
): Promise<SessionUser> {
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw new Unauthorized("Não autenticado.");

  const claims = await jwt.verify(token).catch(() => false as const);
  const userId = claims ? Number(claims.sub) : Number.NaN;
  if (!claims || !Number.isInteger(userId))
    throw new Unauthorized("Token inválido ou expirado.");

  const perfil = claims.perfil;
  if (perfil !== undefined && typeof perfil !== "number")
    throw new Unauthorized("Token inválido ou expirado.");
  return authService.session(userId, perfil);
}

const denied = (need: string) =>
  new Forbidden({ error: "Sem permissão para esta ação.", need });

/**
 * Route macros (each derives `user`):
 * - `auth: true`: any logged-in user
 * - `permission: 'x.y'`: 403 `{ error, need }` without it
 * - `anyPermission: ['a', 'b']`: passes with any of them; the fine rule stays in the service
 */
export const authPlugin = new Elysia({ name: "auth.plugin" })
  .use(jwtPlugin)
  .macro({
    auth: {
      async derive({ headers, jwt }) {
        return { user: await authenticate(headers.authorization, jwt) };
      },
    },
    permission: (key: PermissionKey) => ({
      async derive({ headers, jwt }) {
        const user = await authenticate(headers.authorization, jwt);
        if (!can(user, key)) throw denied(key);
        return { user };
      },
    }),
    anyPermission: (keys: PermissionKey[]) => ({
      async derive({ headers, jwt }) {
        const user = await authenticate(headers.authorization, jwt);
        if (!keys.some((k) => can(user, k))) throw denied(keys.join(" | "));
        return { user };
      },
    }),
  });
