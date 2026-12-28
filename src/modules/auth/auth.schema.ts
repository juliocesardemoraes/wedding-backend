import { t, type UnwrapModels } from "elysia";

const VerComo = t.Object({
  perfil_id: t.Number(),
  perfil_nome: t.String(),
  perfil_real: t.Nullable(t.String()),
  nome_real: t.String(),
});

const SessionUser = t.Object({
  id: t.Number(),
  name: t.String(),
  email: t.String(),
  active: t.Boolean(),
  role_id: t.Nullable(t.Number()),
  role_name: t.Nullable(t.String()),
  role_is_system: t.Boolean(),
  is_admin: t.Boolean(),
  permissions: t.Array(t.String()),
  allowed_lines: t.Array(t.Number()),
  unit_ids: t.Array(t.Number()),
  setor_ids: t.Array(t.Number()),
  all_units: t.Boolean(),
  turno_id: t.Nullable(t.Number()),
  turno_name: t.Nullable(t.String()),
  turno_start: t.Nullable(t.String()),
  turno_end: t.Nullable(t.String()),
  can_locked: t.Boolean(),
  ver_como: t.Optional(VerComo),
});

const UserEnvelope = t.Object({ user: SessionUser });

export const AuthSchema = {
  SessionUser,
  Login: {
    Body: t.Object({
      email: t.Optional(t.String()),
      password: t.Optional(t.String()),
    }),
    Response: t.Object({ token: t.String(), user: SessionUser }),
  },
  MeGet: { Response: UserEnvelope },
  MePut: {
    Body: t.Object({
      name: t.Optional(t.Nullable(t.String())),
      current_password: t.Optional(t.Nullable(t.String())),
      new_password: t.Optional(t.Nullable(t.String())),
    }),
    Response: UserEnvelope,
  },
  VerComoPerfis: {
    Response: t.Object({
      perfis: t.Array(
        t.Object({ id: t.Number(), name: t.String(), description: t.String() }),
      ),
    }),
  },
  VerComoStart: {
    Params: t.Object({ id: t.Number() }),
    Response: t.Object({
      token: t.String(),
      perfil: t.Object({ id: t.Number(), name: t.String() }),
    }),
  },
  VerComoStop: { Response: t.Object({ ok: t.Boolean() }) },
};

export type AuthSchema = UnwrapModels<typeof AuthSchema>;
export type SessionUser = AuthSchema["SessionUser"];
export type JwtClaims = { sub: string; perfil?: number };
