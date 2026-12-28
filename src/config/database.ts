import "reflect-metadata";
import pg from "pg";
import { DataSource } from "typeorm";
import { entities } from "../database/entities";
import { migrations } from "../database/migrations";
import { env } from "./env";
import { APP_TZ } from "./timezone";

pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number.parseInt(v, 10));
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => Number.parseFloat(v));
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
pg.types.setTypeParser(pg.types.builtins.TIME, (v) => v.slice(0, 5));

export const AppDataSource = new DataSource({
  type: "postgres",
  driver: pg,
  url: env.DATABASE_URL,
  ssl: env.PGSSL ? { rejectUnauthorized: false } : false,
  entities,
  migrations,
  migrationsTableName: "migrations",
  synchronize: false,
  migrationsRun: env.MIGRATIONS_RUN,
  extra: { options: `-c timezone=${APP_TZ}` },
  logging: env.DB_LOGGING,
});

export async function initDatabase(): Promise<DataSource> {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  return AppDataSource;
}

export async function closeDatabase(): Promise<void> {
  if (AppDataSource.isInitialized) await AppDataSource.destroy();
}
