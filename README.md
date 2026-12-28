# Mr.Cook Produção — API v2

Bun + Elysia v2 + TypeORM + PostgreSQL (>= 15). Structure, schema and routes: [MIGRATION.md](MIGRATION.md). Business rules: [docs/SPEC.md](docs/SPEC.md).

```sh
cp .env.example .env   # set DATABASE_URL and JWT_SECRET
bun install
bun run migration:run
bun run dev            # http://localhost:3001/api/health · docs at /api/docs
```

| Script | Does |
|---|---|
| `dev` / `start` | run the API (watch / plain) |
| `test` | `bun test` |
| `typecheck` | `tsc --noEmit` |
| `migration:create src/database/migrations/<Name>` | empty migration |
| `migration:generate src/database/migrations/<Name>` | migration from the entity diff |
| `migration:run` / `migration:revert` / `migration:show` | apply / undo last / list |

`bun test` runs the HTTP tests without a database. Set `TEST_DATABASE_URL` (a throwaway DB: the suite drops and recreates the schema) to also run the DB-backed ones.
