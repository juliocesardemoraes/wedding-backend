import {
  BadRequest,
  Forbidden,
  NotFound,
  Unauthorized,
} from "../../shared/errors/http-errors";
import {
  burnPasswordCheck,
  hashPassword,
  verifyPassword,
} from "../../shared/utils/password";
import { auditService } from "../audit/audit.service";
import { PERMISSION_KEYS } from "../roles/permissions.catalog";
import { rolesRepository } from "../roles/roles.repository";
import { usersRepository } from "../users/users.repository";
import type { AuthSchema, SessionUser } from "./auth.schema";

const MIN_PASSWORD = 4;
const VER_COMO_ACTION = "Ver sistema como perfil";

export const can = (user: SessionUser, key: string) =>
  user.is_admin || user.permissions.includes(key);

const canImpersonate = (user: SessionUser) =>
  !user.ver_como && can(user, "perfil.ver_como");

const realActor = (user: SessionUser) => ({
  id: user.id,
  name: user.ver_como?.nome_real ?? user.name,
});

export const authService = {
  async session(userId: number, perfilId?: number): Promise<SessionUser> {
    const row = await usersRepository.sessionRow(userId);
    if (!row || !row.active) throw new Unauthorized("Sessão inválida.");

    const isAdmin = !!row.role_is_system;
    const permissions = isAdmin
      ? [...PERMISSION_KEYS]
      : row.role_id
        ? await rolesRepository.permissionKeys(row.role_id)
        : [];

    const user: SessionUser = {
      id: row.id,
      name: row.name,
      email: row.email,
      active: row.active,
      role_id: row.role_id,
      role_name: row.role_name,
      role_is_system: isAdmin,
      is_admin: isAdmin,
      permissions,
      allowed_lines: [],
      unit_ids: row.unit_ids,
      setor_ids: row.setor_ids,
      all_units:
        isAdmin ||
        permissions.includes("lancamentos.view_all") ||
        row.unit_ids.length === 0,
      turno_id: row.turno_id,
      turno_name: row.turno_name,
      turno_start: row.turno_start,
      turno_end: row.turno_end,
      can_locked: isAdmin || permissions.includes("locked.edit"),
    };
    if (perfilId === undefined) return user;

    const perfil = await rolesRepository.findById(perfilId);
    if (!perfil || perfil.isSystem || !canImpersonate(user))
      throw new Unauthorized('Sessão de "ver como" inválida.');

    const perms = await rolesRepository.permissionKeys(perfil.id);
    return {
      ...user,
      name: `${user.name} (como perfil ${perfil.name})`,
      role_id: perfil.id,
      role_name: perfil.name,
      role_is_system: false,
      is_admin: false,
      permissions: perms,
      all_units:
        perms.includes("lancamentos.view_all") || user.unit_ids.length === 0,
      can_locked: perms.includes("locked.edit"),
      ver_como: {
        perfil_id: perfil.id,
        perfil_nome: perfil.name,
        perfil_real: user.role_name,
        nome_real: user.name,
      },
    };
  },

  async login(body: AuthSchema["Login"]["Body"]): Promise<SessionUser> {
    const email = body.email?.trim();
    const password = body.password;
    if (!email || !password) throw new BadRequest("Informe e-mail e senha.");

    const row = await usersRepository.findForLogin(email);
    const ok = row
      ? await verifyPassword(password, row.passwordHash)
      : await burnPasswordCheck(password);
    if (!row || !ok || !row.active)
      throw new Unauthorized("E-mail ou senha inválidos.");
    return authService.session(row.id);
  },

  async updateMe(
    user: SessionUser,
    body: AuthSchema["MePut"]["Body"],
  ): Promise<SessionUser> {
    if (user.ver_como)
      throw new Forbidden(
        'No modo "ver como" não é possível alterar nome ou senha. Volte ao seu perfil.',
      );

    const row = await usersRepository.findWithPassword(user.id);
    if (!row) throw new NotFound("Usuário não encontrado.");

    const name = body.name?.trim();
    const newPassword = body.new_password || "";
    const changes: string[] = [];
    const patch: { name?: string; passwordHash?: string } = {};

    if (name && name !== row.name) {
      patch.name = name;
      changes.push(`Nome: ${row.name} → ${name}`);
    }
    if (newPassword) {
      if (newPassword.length < MIN_PASSWORD)
        throw new BadRequest(
          `A nova senha deve ter ao menos ${MIN_PASSWORD} caracteres.`,
        );
      if (
        !body.current_password ||
        !(await verifyPassword(body.current_password, row.passwordHash))
      )
        throw new BadRequest("A senha atual está incorreta.");
      patch.passwordHash = await hashPassword(newPassword);
      changes.push("Senha alterada");
    }

    if (changes.length) {
      await usersRepository.update(row.id, patch);
      await auditService.log(
        user,
        "meu_perfil",
        `${row.name} (${row.email})`,
        "Edição",
        changes.join(" · "),
      );
    }
    return authService.session(row.id);
  },

  async listImpersonableRoles(user: SessionUser) {
    if (!canImpersonate(user))
      throw new Forbidden(
        "Sem permissão para ver o sistema como outro perfil.",
      );
    return rolesRepository.listNonSystem();
  },

  async startImpersonation(user: SessionUser, roleId: number) {
    if (!canImpersonate(user))
      throw new Forbidden(
        "Sem permissão para ver o sistema como outro perfil.",
      );
    const perfil = await rolesRepository.findById(roleId);
    if (!perfil) throw new BadRequest("Perfil inválido.");
    if (perfil.isSystem)
      throw new BadRequest("Não é possível ver o sistema como Administrador.");

    await auditService.log(
      realActor(user),
      "perfil",
      perfil.name,
      VER_COMO_ACTION,
      `Início · ${user.name} (perfil real: ${user.role_name || "—"}) · válido por 1 hora`,
    );
    return { id: perfil.id, name: perfil.name };
  },

  async stopImpersonation(user: SessionUser) {
    if (user.ver_como)
      await auditService.log(
        realActor(user),
        "perfil",
        user.ver_como.perfil_nome,
        VER_COMO_ACTION,
        "Fim (voltou ao próprio perfil)",
      );
    return { ok: true };
  },
};
