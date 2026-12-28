import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from "typeorm";
import type { User } from "../users/user.entity";

@Entity("audit_logs")
@Index("idx_audit_logs_entity", ["entity"])
@Index("idx_audit_logs_created_at", { synchronize: false })
export class AuditLog {
  @PrimaryGeneratedColumn("identity", {
    type: "bigint",
    generatedIdentity: "ALWAYS",
  })
  id: number;

  @Column({ type: "varchar", length: 60 })
  entity: string;

  @Column({ name: "entity_code", type: "text" })
  entityCode: string;

  @Column({ type: "varchar", length: 80 })
  action: string;

  @Column({ type: "text", default: "" })
  details: string;

  @Column({ type: "text", default: "" })
  justification: string;

  @Column({ name: "user_id", type: "int", nullable: true })
  userId: number | null;

  @ManyToOne("User", { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "user_id" })
  user: Relation<User> | null;

  @Column({ name: "user_name", type: "varchar", length: 160 })
  userName: string;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
