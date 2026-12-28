import { auditRepository } from "./audit.repository";

export type Actor = { id: number | null; name: string };

export const auditService = {
  log(
    actor: Actor,
    entity: string,
    code: string | number | null,
    action: string,
    details = "",
    justification = "",
  ) {
    return auditRepository.insert({
      entity,
      entityCode: code == null ? "" : String(code),
      action,
      details,
      justification,
      userId: actor.id,
      userName: actor.name,
    });
  },
};
