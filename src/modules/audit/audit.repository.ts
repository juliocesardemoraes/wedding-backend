import { currentManager } from "../../shared/database/transaction";
import { AuditLog } from "./audit-log.entity";

export const auditRepository = {
  insert: (
    row: Pick<
      AuditLog,
      | "entity"
      | "entityCode"
      | "action"
      | "details"
      | "justification"
      | "userId"
      | "userName"
    >,
  ) => currentManager().getRepository(AuditLog).insert(row),
};
