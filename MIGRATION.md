# MIGRATION.md: Mr.Cook Produção v2 (Elysia + TypeORM)

This is a mockup of the v2 backend. It shows where every piece goes, **what goes in the database (tables, PK, FK, indexes)** and **which routes exist**. There is no implementation code here.

Business rules (what each route has to validate and do) are in [`docs/SPEC.md`](docs/SPEC.md). This file covers structure, schema and routes.

- **Runtime:** Bun + Elysia v2
- **ORM:** TypeORM (decorators) + PostgreSQL
- **Auth:** `@elysia/bearer` + `@elysia/jwt`
- **Routes:** every route stays under `/api` with the **same paths as the old backend**, so `mrcook-producao-frontend` keeps working.

---

## 1. Folder structure

```text
producao-backend-v2/
├─ src/
│  ├─ index.ts                     # starts the process: await initDatabase(); app.listen(env.PORT)
│  ├─ app.ts                       # composes everything: new Elysia({ prefix: '/api' }).use(...) ; export type App
│  │
│  ├─ config/                      # EVERYTHING configuration
│  │  ├─ env.ts                    # reads and validates process.env (fails at boot if JWT_SECRET/DATABASE_URL is missing)
│  │  ├─ database.ts               # TypeORM DataSource (entities glob, migrations, timezone America/Sao_Paulo, ssl)
│  │  ├─ timezone.ts               # process.env.TZ = 'America/Sao_Paulo' (imported first)
│  │  ├─ cors.ts                   # @elysia/cors options from CORS_ORIGIN
│  │  ├─ jwt.ts                    # @elysia/jwt plugin (secret, exp), plus "ver como" token (1h)
│  │  └─ openapi.ts                # @elysia/openapi (optional, /api/docs)
│  │
│  ├─ database/
│  │  ├─ migrations/               # TypeORM migrations (0001-baseline.ts, ...) — NO synchronize
│  │  ├─ seeds/                    # explicit seed: roles, admin, unit, lines, setores, turnos, condições
│  │  │  ├─ index.ts               # bun run seed
│  │  │  └─ demo.seed.ts           # only when SEED_DEMO=true
│  │  └─ import/                   # one-off scripts: copy data from the old DB (§6)
│  │
│  ├─ shared/
│  │  ├─ plugins/
│  │  │  ├─ auth.plugin.ts         # macros: auth, permission('key'), anyPermission([...]), turno
│  │  │  └─ error.plugin.ts        # onError: PG codes → 400/409, unknown → 500 { error }
│  │  ├─ database/
│  │  │  ├─ transaction.ts         # tx(fn) via AsyncLocalStorage → currentManager()
│  │  │  └─ advisory-lock.ts       # lock('rt:12'), lock('saldo:3:insumo:5') → pg_advisory_xact_lock
│  │  ├─ errors/http-errors.ts     # NotFound, Forbidden, Conflict, Refused(status, body)
│  │  ├─ utils/
│  │  │  ├─ dates.ts               # todayISO(), nowHHMM(), weekStart(), addDays()  (Sunday→Saturday)
│  │  │  ├─ codes.ts               # rtCode(), planCode(), chamadoCode(), productCode()
│  │  │  ├─ numbers.ts             # r2, r4, EPS
│  │  │  └─ diff.ts                # "Field: a → b · ..." for the audit log
│  │  └─ enums.ts                  # every TS enum mirrored from the DB enums (§3.0)
│  │
│  └─ modules/                     # FEATURE BASED — each has controller/service/repository/schema/entity
│     ├─ health/
│     ├─ auth/
│     ├─ users/
│     ├─ roles/                    # + permissions.catalog.ts (the 50 permission keys)
│     ├─ audit/
│     ├─ units/
│     ├─ lines/
│     ├─ turnos/
│     ├─ condicoes/
│     ├─ insumos/
│     ├─ products/
│     ├─ fornecedores/
│     ├─ setores/
│     ├─ residuos/
│     ├─ catalog/                  # DELETE /catalog/:type/:id + legacy views (variedades, componentes, cavacos, embalagens)
│     ├─ rts/                      # RT (Relatório de Turno) = old "lancamentos"
│     ├─ productions/
│     ├─ planejamento/
│     ├─ estoque/
│     │  ├─ stock-lines/           # the "linha de saldo" (item + attributes)
│     │  ├─ moves/                 # entrada, saída, transfer, correction, comprovante
│     │  ├─ saldos/                # balances, history, admin card
│     │  ├─ conferencia/           # stock count + lock
│     │  ├─ resumo/                # stock summary
│     │  ├─ config/                # field config per setor, descarga, compradores
│     │  └─ estoque.controller.ts  # composes the sub-routers under /estoque
│     ├─ custeio/
│     │  ├─ config/  ├─ compras/  ├─ indiretos/  ├─ preco/  ├─ relatorios/
│     │  └─ custeio.controller.ts
│     ├─ manutencao/
│     │  ├─ maquinas/  ├─ pecas/  ├─ causas/  ├─ chamados/  ├─ agenda/  ├─ painel/  ├─ config/
│     │  └─ manutencao.controller.ts
│     ├─ dashboard/                # /inicio, /dashboard, /painel, prefs
│     ├─ reports/                  # /reports/:type, /estoque/report
│     └─ search/
├─ test/                           # bun test — services directly, controllers via app.handle()
├─ docs/SPEC.md                    # business rules
├─ .env / .env.example
├─ package.json
└─ tsconfig.json                   # experimentalDecorators + emitDecoratorMetadata (TypeORM)
```

### Files inside one module (example: `modules/units/`)

```text
modules/units/
├─ unit.entity.ts           # TypeORM @Entity('units') — WHAT GOES IN THE DB
├─ units.repository.ts      # only DB access: findAll, findById, findByName, insert, update
├─ units.service.ts         # business rules (uniqueness, create default setores, audit)
├─ units.schema.ts          # Elysia `t` schemas: Body/Params/Query/Response per route + UnwrapModels types
└─ units.controller.ts      # Elysia router: new Elysia({ prefix: '/units' }).use(authPlugin).get(...)
```

Layer rules:

| Layer | Knows | Never does |
|---|---|---|
| `*.controller.ts` | Elysia context (params, body, user, status) and the schemas | SQL, business rules |
| `*.service.ts` | plain values, repositories of **any** module, `tx()`, audit | Elysia context |
| `*.repository.ts` | `currentManager().getRepository(Entity)` / QueryBuilder | permissions, HTTP |
| `*.schema.ts` | `t.Object(...)` request/response contracts | DB columns |
| `*.entity.ts` | table, columns, PK/FK, relations, indexes | logic |

```ts
// shape only — units.controller.ts
export const unitsController = new Elysia({ prefix: '/units' })
  .use(authPlugin)
  .get('/', { auth: true, query: UnitsSchema.ListGet.Query }, ({ query }) => unitsService.list(query.all))
  .post('/', { permission: 'catalog.manage', body: UnitsSchema.Post.Body }, ({ body, user }) => unitsService.create(body, user))
  .put('/:id', { permission: 'catalog.manage', params: IdParams, body: UnitsSchema.ByIdPut.Body },
       ({ params, body, user }) => unitsService.update(params.id, body, user))
```

`auth.plugin.ts` macros:

| Macro | Does |
|---|---|
| `auth: true` | verifies the Bearer JWT, loads the user, derives `user` (permissions, unit_ids, setor_ids, is_admin, all_units, can_locked, ver_como) |
| `permission: 'x.y'` | `auth` + 403 `{ error, need }` |
| `anyPermission: ['a','b']` | `auth` + passes with any of them |
| `turno: true` | `turno.obrigatorio` users without an open RT → 409 `{ turno_obrigatorio, need_rt }` |

---

## 2. Relationships overview

```mermaid
erDiagram
  roles ||--o{ role_permissions : has
  roles ||--o{ users : has
  turnos ||--o{ users : default_shift
  users }o--o{ units : user_units
  users }o--o{ setores : user_setores
  units ||--o{ setores : has
  lines ||--o{ products : has
  products }o--o{ insumos : product_components
  fornecedores ||--o{ fornecedor_segmentos : has
  fornecedores ||--o{ fornecedor_marcas : has
  insumos ||--o{ fornecedor_marcas : for_item
  residuos ||--o{ residuo_marcas : has

  units ||--o{ rts : has
  users ||--o{ rts : responsible
  turnos ||--o{ rts : shift
  rts ||--o{ productions : has
  rts ||--o{ rt_conferencias : has
  products ||--o{ productions : made
  planejamentos ||--o{ productions : linked
  productions ||--o{ production_consumptions : consumes
  productions ||--o{ production_materias_primas : uses_potato
  products ||--o{ planejamentos : planned
  rts ||--o{ planejamentos : executing

  stock_lines ||--o{ stock_moves : ledger
  setores ||--o{ stock_moves : location
  rts ||--o{ stock_moves : generated
  productions ||--o{ stock_moves : generated
  stock_moves ||--o{ stock_moves : correcao_de
  setores ||--o| stock_conferencias : open_count
  stock_lines ||--o{ stock_line_checks : last_count

  units ||--o{ maq_maquinas : has
  maq_maquinas }o--o{ maq_pecas : maq_peca_vinculos
  maq_maquinas ||--o{ maq_chamados : tickets
  maq_chamados ||--o{ maq_chamado_eventos : timeline
  maq_chamados ||--o{ maq_chamado_pecas : parts
  maq_chamados ||--o{ maq_pausas : pauses
  maq_tarefas ||--o{ maq_pausas : pauses
```

---

## 3. Database schema

Conventions:
- `id` = `integer GENERATED ALWAYS AS IDENTITY` PK unless noted. `bigint` for the high-volume tables (`stock_moves`, `audit_logs`).
- Booleans are real `boolean`, business dates are `date`, wall-clock times are `time`, money and quantities are `numeric`. **The API still returns `YYYY-MM-DD` / `HH:MM` strings and numbers.**
- `created_at timestamptz NOT NULL DEFAULT now()` wherever it is listed.
- FK rule written as `→ table (ON DELETE …)`. The default is `RESTRICT`.
- Lists and JSON that used to be `|`-joined text or JSON in text columns are now **join tables** or `jsonb`.
- Every unique index on a name is on `lower(name)` (case-insensitive).

### 3.0 Postgres enums (`shared/enums.ts` mirrors them)

| Enum | Values |
|---|---|
| `insumo_classificacao` | materia_prima, cavaco, componente |
| `insumo_uso_rendimento` | nao, batata, gordura |
| `item_tipo` (condição scope) | batata, componente, fardo, residuo, peca |
| `setor_tipo` | producao, processo, residuos, manutencao |
| `rt_status` | andamento, concluida |
| `qualidade` | Excelente, Boa, Regular, Ruim |
| `plan_status` (stored) | planejado, incompleto, concluido |
| `item_kind` | insumo, produto, residuo, peca |
| `move_kind` | entrada, saida |
| `move_tipo` | manual, outro, baixa_producao, gordura_vazia, entrada_producao, transferencia, correcao, ajuste, conferencia, baixa_manutencao, estorno_manutencao |
| `motivo_tipo` | compra, devolucao, ajuste, outro, consumo, venda, perda, devolucao_forn |
| `ponta_kind` | setor, unidade, fabrica, fornecedor, producao, outro, venda |
| `tamanho` | G, M, P |
| `conferencia_tipo` | insumos, fardos |
| `custo_metodo` | semanal, medio |
| `custo_rateio` | kg, fardos |
| `maquina_situacao` | funcionando, parada |
| `urgencia` | baixa, media, alta, critica |
| `chamado_status` | aberto, confirmado, em_atendimento, pausado, finalizado, cancelado |
| `motivo_pausa` | peca, outro_chamado, fim_turno, outro, reaberto |
| `tarefa_tipo` | tarefa, evento |
| `tarefa_status` | pendente, andamento, pausada, concluida |
| `importancia` | alta, media, baixa |
| `tarefa_destino` | usuario, perfil, todos |
| `repeticao` | diaria, semanal, mensal |
| `maq_config_papel` | responsavel_alt, alerta_compra |

### 3.1 `modules/roles` · `modules/users` · `modules/audit`

**roles** (`role.entity.ts`)
| column | type | null | default | key |
|---|---|---|---|---|
| id | int | no | identity | **PK** |
| name | varchar(80) | no | | UNIQUE (lower) |
| description | text | no | '' | |
| is_system | boolean | no | false | (true = Administrador) |
| created_at | timestamptz | no | now() | |

**role_permissions** (`role-permission.entity.ts`)
| column | type | key |
|---|---|---|
| role_id | int | **PK**, FK → roles (CASCADE) |
| permission_key | varchar(60) | **PK** (must exist in `permissions.catalog.ts`) |

**users** (`user.entity.ts`)
| column | type | null | default | key |
|---|---|---|---|---|
| id | int | no | identity | **PK** |
| name | varchar(120) | no | | |
| email | varchar(160) | no | | UNIQUE (lower) WHERE deleted_at IS NULL |
| password_hash | text | no | | |
| role_id | int | yes | | FK → roles (RESTRICT) |
| turno_id | int | yes | | FK → turnos (SET NULL) |
| active | boolean | no | true | |
| deleted_at | timestamptz | yes | | soft delete (replaces `deleted` + the email rename) |
| created_at | timestamptz | no | now() | |

**user_units**: PK (`user_id` FK → users CASCADE, `unit_id` FK → units CASCADE)
**user_setores**: PK (`user_id` FK → users CASCADE, `setor_id` FK → setores CASCADE)
**user_lines**: PK (`user_id`, `line_id`). Optional; it was never enforced. Drop it unless you decide to use it.

**user_preferences** (old `dashboard_prefs`)
| column | type | key |
|---|---|---|
| user_id | int | **PK**, FK → users (CASCADE) |
| dashboard | jsonb | default '{}' |
| painel | jsonb | default '{"cards":[]}' |
| updated_at | timestamptz | |

**audit_logs** (old `deletion_audit`)
| column | type | null | key |
|---|---|---|---|
| id | bigint | no | **PK** |
| entity | varchar(60) | no | INDEX |
| entity_code | text | no | |
| action | varchar(80) | no | |
| details | text | no | |
| justification | text | no | |
| user_id | int | yes | FK → users (SET NULL) |
| user_name | varchar(160) | no | (frozen; shows "X (como perfil Y)") |
| created_at | timestamptz | no | INDEX (desc) |

### 3.2 Catalog: `units`, `lines`, `turnos`, `condicoes`, `insumos`, `products`, `fornecedores`, `setores`, `residuos`

**units**
| column | type | null | default | key |
|---|---|---|---|---|
| id | int | no | identity | **PK** |
| name | varchar(120) | no | | UNIQUE (lower) |
| active | boolean | no | true | |
| resumo_estoque | jsonb | yes | | stock summary indicators (null = default) |

**lines**: id **PK**, name UNIQUE (lower), active.

**turnos**: id **PK**, name UNIQUE (lower), start_time time, end_time time, active.

**condicoes**
| column | type | null | key |
|---|---|---|---|
| id | int | no | **PK** |
| name | varchar(80) | no | UNIQUE (lower) |
| codigo | varchar(40) | yes | UNIQUE (e.g. `sem_acabamento`) |
| tipos | item_tipo[] | no | CHECK cardinality ≥ 1 |
| active | boolean | no | |

**insumos**
| column | type | null | default | key |
|---|---|---|---|---|
| id | int | no | identity | **PK** |
| name | varchar(120) | no | | INDEX |
| classificacao | insumo_classificacao | no | componente | |
| uso_rendimento | insumo_uso_rendimento | no | nao | |
| tipo_embalagem | varchar(30) | yes | | Saco, Fardo, Caixa, Pacote, Unidade, Quilograma, Metro cúbico |
| sigla | varchar(5) | yes | | SC, FD, CX, PCT, UND, KG, m³ (derived) |
| peso | numeric(12,3) | no | 0 | kg per unit |
| so_qualidade | boolean | no | false | CHECK (classificacao='cavaco') = so_qualidade |
| active | boolean | no | true | |
| created_at | timestamptz | no | now() | |

**products**
| column | type | null | key |
|---|---|---|---|
| id | int | no | **PK** |
| codigo | varchar(20) | no | UNIQUE (`PRD-001`) |
| name | varchar(120) | no | UNIQUE (lower) |
| line_id | int | no | FK → lines (RESTRICT) |
| peso_fardo | numeric(10,3) | no | kg per fardo |
| active | boolean | no | |

**product_components**: PK (`product_id` FK → products CASCADE, `insumo_id` FK → insumos RESTRICT)

**fornecedores**: id **PK**, name varchar(160), obs text, active, created_at.
**fornecedor_segmentos**: PK (`fornecedor_id` FK → fornecedores CASCADE, `segmento` varchar(80)). Values: Batata, Cavaco, Granel, Peças, or a component name.
**fornecedor_marcas**
| column | type | key |
|---|---|---|
| id | int | **PK** |
| fornecedor_id | int | FK → fornecedores (CASCADE) |
| insumo_id | int | FK → insumos (CASCADE), componentes only |
| name | varchar(80) | UNIQUE (fornecedor_id, insumo_id, lower(name)) |

**setores** (stocks)
| column | type | null | default | key |
|---|---|---|---|---|
| id | int | no | identity | **PK** |
| unit_id | int | no | | FK → units (RESTRICT) |
| name | varchar(80) | no | | UNIQUE (unit_id, lower(name)) |
| tipo | setor_tipo | no | | |
| active | boolean | no | true | |
| registra | boolean | no | true | false = "locked" stock (destination only) |
| recebe_producao | boolean | no | false | UNIQUE (unit_id) WHERE recebe_producao; CHECK tipo='processo' |
| recebe_caixas | boolean | no | false | UNIQUE (unit_id) WHERE recebe_caixas; CHECK tipo='residuos' |
| config | jsonb | no | '{}' | entrada/saída field modes, pontas, released units/setores/fornecedores |

**residuos**: id **PK**, name, unidade_medida varchar(5) default 'CX', outras_marcas boolean (UNIQUE WHERE outras_marcas AND active), active, created_at.
**residuo_marcas**: id **PK**, `residuo_id` FK → residuos (CASCADE), `marca` varchar(80). A brand may belong to only one active resíduo; the service enforces this.

### 3.3 `modules/rts` (Relatório de Turno) · `modules/productions`

**rts** (old `ops`)
| column | type | null | default | key |
|---|---|---|---|---|
| id | int | no | identity | **PK** |
| code | varchar(20) | no | | UNIQUE (`RT-YYYYMMDD-NNN`) |
| op_date | date | no | | INDEX |
| end_date | date | yes | | |
| start_time | time | no | | |
| end_time | time | yes | | |
| unit_id | int | no | | FK → units (RESTRICT) |
| turno_id | int | yes | | FK → turnos (SET NULL) |
| responsible_user_id | int | no | | FK → users (RESTRICT); **UNIQUE WHERE status='andamento'** (one open RT per person) |
| status | rt_status | no | andamento | INDEX |
| eq_escalados / eq_presentes / eq_faltas / eq_atrasos | int | yes | | CHECK ≥ 0 |
| eq_motivo | text | yes | | |
| ocorrencias | text[] | no | '{}' | |
| ocorrencia_outro | text | yes | | |
| ocorrencias_obs | text | yes | | |
| cav_insumo_id | int | yes | | FK → insumos (SET NULL) |
| cav_fornecedor_id | int | yes | | FK → fornecedores (SET NULL) |
| cav_qualidade | qualidade | yes | | |
| cav_obs | text | yes | | |
| created_at | timestamptz | no | now() | |

**rt_counters**: `op_date` date **PK**, `last_seq` int. Read and incremented inside the transaction (`UPDATE … RETURNING`).

**rt_conferencias** (old `op_conferencias`)
| column | type | key |
|---|---|---|
| id | int | **PK** |
| rt_id | int | FK → rts (CASCADE), INDEX |
| setor_id | int null | FK → setores (SET NULL) |
| setor_name | varchar(80) | (frozen) |
| tipo | conferencia_tipo | |
| conferido_por | varchar(160) | |
| conferido_em | timestamptz | |
| linhas | jsonb | counted lines snapshot |
| obs | text | |

**productions**
| column | type | null | key |
|---|---|---|---|
| id | int | no | **PK** |
| rt_id | int | no | FK → rts (CASCADE), INDEX |
| planejamento_id | int | yes | FK → planejamentos (SET NULL), INDEX |
| product_id | int | no | FK → products (RESTRICT) |
| line_id | int | no | FK → lines (RESTRICT) |
| responsible_user_id | int | yes | FK → users (SET NULL) |
| operator_name | varchar(160) | no | (frozen) |
| turno_id | int | yes | FK → turnos (SET NULL) |
| bags | int | no | CHECK ≥ 0 (fardos) |
| kg | numeric(12,3) | no | bags × peso_fardo |
| perda | numeric(12,3) | no | default 0 |
| start_time | time | no | |
| end_time | time | yes | |
| obs | text | yes | |
| created_at | timestamptz | no | |

**production_consumptions**
| column | type | key |
|---|---|---|
| id | int | **PK** |
| production_id | int | FK → productions (CASCADE), INDEX |
| insumo_id | int | FK → insumos (RESTRICT) |
| qty | numeric(12,3) | CHECK > 0 |
| marca | varchar(80) | default '' |
| fornecedor_id | int null | FK → fornecedores (SET NULL) |

**production_materias_primas** (old `materia_prima`)
| column | type | key |
|---|---|---|
| id | int | **PK** |
| production_id | int | FK → productions (CASCADE), INDEX |
| insumo_id | int | FK → insumos (RESTRICT) |
| fornecedor_id | int null | FK → fornecedores (SET NULL) |
| condicao_id | int null | FK → condicoes (SET NULL) |
| data_entrada | date null | |
| qualidade | qualidade null | required when qtd_sacos > 0 |
| qtd_sacos | numeric(12,3) | |
| obs | text | |

**production_drafts**: PK (`user_id` FK → users CASCADE, `rt_id` FK → rts CASCADE), `payload` jsonb, `updated_at` timestamptz.

### 3.4 `modules/planejamento`

**planejamentos**
| column | type | null | default | key |
|---|---|---|---|---|
| id | int | no | identity | **PK** |
| code | varchar(20) | no | | UNIQUE (`PL-dd/mm/aa-NNN`) |
| plan_date | date | no | | INDEX |
| product_id | int | no | | FK → products (RESTRICT) |
| line_id | int | no | | FK → lines (RESTRICT) |
| insumo_id | int | yes | | FK → insumos (SET NULL), potato variety |
| unit_id | int | yes | | FK → units (SET NULL), null = all units |
| bags_meta | numeric(10,2) | no | | CHECK > 0 |
| kg_meta | numeric(12,3) | no | | |
| status | plan_status | no | planejado | (computed statuses are not stored) |
| rt_id | int | yes | | FK → rts (SET NULL), current or last execution |
| assumed_by | int | yes | | FK → users (SET NULL); **UNIQUE WHERE assumed_by IS NOT NULL** (one running plan per person) |
| assumed_turno_id | int | yes | | FK → turnos (SET NULL) |
| obs | text | yes | | |
| created_by | int | yes | | FK → users (SET NULL) |
| created_at | timestamptz | no | now() | |

### 3.5 `modules/estoque`

#### Change from the old model
The "linha de saldo" (item + attributes) becomes its own table, **`stock_lines`**. Moves point at it with a real FK instead of repeating `item_kind/item_id/line_id/marca/forn_id/condicao_id/tamanho` on every row. "Trocar item" then just repoints `stock_line_id`.

**stock_lines** (`stock-lines/stock-line.entity.ts`)
| column | type | null | key |
|---|---|---|---|
| id | int | no | **PK** |
| item_kind | item_kind | no | |
| insumo_id | int | yes | FK → insumos (RESTRICT) |
| product_id | int | yes | FK → products (RESTRICT) |
| residuo_id | int | yes | FK → residuos (RESTRICT) |
| peca_id | int | yes | FK → maq_pecas (RESTRICT) |
| line_id | int | yes | FK → lines (RESTRICT), products only |
| marca | varchar(80) | no | default '', components only |
| fornecedor_id | int | yes | FK → fornecedores (RESTRICT), components only |
| condicao_id | int | yes | FK → condicoes (RESTRICT) |
| tamanho | tamanho | yes | resíduos only |
| | | | CHECK exactly one item FK is set and it matches `item_kind` |
| | | | UNIQUE NULLS NOT DISTINCT (item_kind, insumo_id, product_id, residuo_id, peca_id, line_id, marca, fornecedor_id, condicao_id, tamanho) (PG ≥ 15) |

**stock_moves** (append-only ledger; balance = Σ entrada − Σ saida per `setor_id + stock_line_id`)
| column | type | null | key |
|---|---|---|---|
| id | bigint | no | **PK** |
| stock_line_id | int | no | FK → stock_lines (RESTRICT) |
| unit_id | int | no | FK → units (RESTRICT) |
| setor_id | int | no | FK → setores (RESTRICT) |
| kind | move_kind | no | |
| tipo | move_tipo | no | |
| qty | numeric(14,4) | no | CHECK > 0 |
| move_date | date | no | |
| user_id | int | yes | FK → users (SET NULL) |
| user_name | varchar(160) | no | |
| rt_id | int | yes | FK → rts (CASCADE), automatic production moves |
| production_id | int | yes | FK → productions (CASCADE) |
| chamado_id | int | yes | FK → maq_chamados (SET NULL), maintenance moves |
| transfer_id | bigint | yes | FK → stock_moves (CASCADE); the saída leg's id |
| correcao_de | bigint | yes | FK → stock_moves (CASCADE) |
| motivo_tipo | motivo_tipo | yes | |
| motivo | text | yes | |
| obs | text | yes | |
| orig_kind | ponta_kind | yes | |
| orig_unit_id / orig_setor_id / orig_fornecedor_id | int | yes | FK → units / setores / fornecedores (SET NULL) |
| orig_text | text | yes | |
| dest_kind | ponta_kind | yes | |
| dest_unit_id / dest_setor_id / dest_fornecedor_id | int | yes | FK → units / setores / fornecedores (SET NULL) |
| dest_text | text | yes | |
| valor_unit | numeric(14,4) | yes | purchase only |
| frete | numeric(14,2) | yes | |
| doc_num | varchar(60) | yes | |
| comprador_id | int | yes | FK → users (SET NULL) |
| comprador_nome | varchar(160) | yes | |
| descarga_unit | numeric(14,4) | yes | frozen at purchase |
| comissao_unit | numeric(14,4) | yes | frozen at purchase |
| created_at | timestamptz | no | |

Indexes: (setor_id, stock_line_id), (production_id), (rt_id), (correcao_de), (transfer_id), (move_date), and a partial index (motivo_tipo) WHERE motivo_tipo='compra'.

**stock_conferencias** (one open count per stock)
| column | type | key |
|---|---|---|
| id | int | **PK** |
| setor_id | int | FK → setores (CASCADE), **UNIQUE** |
| rascunho | boolean | |
| linhas | jsonb | |
| obs | text | |
| started_by | int null | FK → users (SET NULL) |
| started_by_name, updated_by_name | varchar(160) | |
| started_at, updated_at | timestamptz | |
| lock_user_id | int null | FK → users (SET NULL) |
| lock_user_name | varchar(160) | |
| lock_until | timestamptz null | lock ends 2 min after the last ping |

**stock_line_checks** ("last count" per line per stock)
| column | type | key |
|---|---|---|
| setor_id | int | **PK**, FK → setores (CASCADE) |
| stock_line_id | int | **PK**, FK → stock_lines (CASCADE) |
| checked_at | timestamptz | |
| user_name | varchar(160) | |
| diferenca | numeric(14,4) | |
| ajustado | boolean | |

**est_descarga** (unloading/commission config per unit + insumo)
| column | type | key |
|---|---|---|
| id | int | **PK** |
| unit_id | int | FK → units (CASCADE) |
| insumo_id | int | FK → insumos (CASCADE) |
| valor | numeric(14,4) null | null = no unloading fee |
| comissao | boolean | purchase requires a buyer |
| | | UNIQUE (unit_id, insumo_id) |

**est_compradores**: `user_id` **PK** FK → users (CASCADE), `comissao` numeric(14,4), `active` boolean, `created_at`.

### 3.6 `modules/custeio`

| table | columns | keys |
|---|---|---|
| **cus_config** | id smallint, metodo custo_metodo ('semanal'), semanas int (4, CHECK 1–26), rateio custo_rateio ('kg'), indiretos boolean (true), alerta_pct numeric (0, CHECK 0–500) | **PK** id, CHECK id = 1 (single row) |
| **cus_departamentos** | id, name varchar(80), line_id int null, active | **PK**; UNIQUE lower(name); line_id FK → lines (SET NULL) |
| **cus_indiretos** | id, unit_id, departamento_id, competencia char(7) `YYYY-MM`, descricao varchar(200), valor numeric(14,2) CHECK > 0, user_id, user_name, created_at | **PK**; FK unit_id → units (RESTRICT), departamento_id → cus_departamentos (RESTRICT), user_id → users (SET NULL); INDEX (competencia, unit_id) |
| **cus_preco_linha** | line_id, impostos, despesas, margem numeric(5,2); CHECK sum < 100 | **PK** line_id, FK → lines (CASCADE) |
| **cus_preco_produto** | product_id, preco_atual numeric(14,2) null | **PK** product_id, FK → products (CASCADE) |

### 3.7 `modules/manutencao`

**maq_maquinas**
| column | type | key |
|---|---|---|
| id | int | **PK** |
| unit_id | int | FK → units (RESTRICT) |
| setor_id | int null | FK → setores (SET NULL) (same unit, checked in the service) |
| name | varchar(120) | UNIQUE (unit_id, lower(name)) |
| codigo | varchar(40) | |
| horas_iniciais | numeric(12,1) | CHECK ≥ 0 |
| obs | text | |
| situacao | maquina_situacao | default funcionando |
| parada_desde | timestamptz null | |
| active | boolean | |
| created_at | timestamptz | |

**maq_maquina_linhas** (replaces the JSON `linhas`): PK (`maquina_id` FK → maq_maquinas CASCADE, `line_id` FK → lines CASCADE)
**maq_causas**: id **PK**, name UNIQUE lower (reserved: "Outro"), active.
**maq_pecas**: id **PK**, name UNIQUE lower, codigo UNIQUE lower NULLS DISTINCT, unidade_medida varchar(5) (UN PC JG KIT M KG L CX PAR), active, created_at.
**maq_peca_vinculos**: PK (`peca_id` FK → maq_pecas CASCADE, `maquina_id` FK → maq_maquinas CASCADE)
**maq_peca_minimos**: PK (`peca_id` FK → maq_pecas CASCADE, `setor_id` FK → setores CASCADE), `minimo` numeric(12,3) CHECK ≥ 0

**maq_chamados**
| column | type | key |
|---|---|---|
| id | int | **PK** |
| codigo | varchar(12) | UNIQUE (`CH-00001`) |
| unit_id | int | FK → units (RESTRICT) |
| maquina_id | int | FK → maq_maquinas (RESTRICT), INDEX |
| peca_id | int null | FK → maq_pecas (SET NULL), the machine component |
| situacao | maquina_situacao | at opening |
| urgencia | urgencia | |
| descricao | text | |
| status | chamado_status | INDEX |
| prazo_dias | int | |
| parada_inicio | timestamptz null | |
| aberto_por | int | FK → users (RESTRICT), INDEX |
| aberto_por_nome, aberto_em | | |
| confirmado_por | int null | FK → users (SET NULL) |
| confirmado_por_nome, confirmado_em | | |
| inicio_por | int null | FK → users (SET NULL) |
| inicio_por_nome, inicio_em | | |
| finalizado_por | int null | FK → users (SET NULL) |
| finalizado_por_nome, finalizado_em | | |
| mecanico_id | int null | FK → users (SET NULL) |
| causa_id | int null | FK → maq_causas (RESTRICT) |
| causa_outro, servico, obs_final | text | |
| situacao_final | maquina_situacao null | |
| parada_min | int null | |
| escalado_em | timestamptz null | |
| cancelado_motivo | text | |
| pausado_em | timestamptz null | |
| pausa_min | int | default 0 |

**maq_chamado_eventos**: id **PK**, `chamado_id` FK → maq_chamados (CASCADE) INDEX, `evento` text, `user_id` FK → users (SET NULL), `user_name`, `em` timestamptz, `obs`.
**maq_chamado_pecas**: id **PK**, `chamado_id` FK → maq_chamados (CASCADE), `peca_id` FK → maq_pecas (RESTRICT), `setor_id` FK → setores (RESTRICT), `qty` numeric CHECK > 0, `stock_move_id` bigint FK → stock_moves (SET NULL).

**maq_tarefas**
| column | type | key |
|---|---|---|
| id | int | **PK** |
| tipo | tarefa_tipo | |
| titulo | varchar(160) | |
| descricao | text | |
| data | date | INDEX |
| hora, hora_fim | time null | CHECK hora_fim > hora |
| importancia | importancia null | required when tipo='tarefa' |
| status | tarefa_status | default pendente |
| destino | tarefa_destino | |
| responsavel_id | int null | FK → users (SET NULL) |
| responsavel_nome | varchar(160) | |
| unit_id | int null | FK → units (SET NULL) |
| maquina_id | int null | FK → maq_maquinas (SET NULL) |
| serie_id | int null | FK → maq_tarefas (CASCADE), INDEX (the first occurrence) |
| repeticao | repeticao null | |
| prazo_dias | int null | CHECK 1–365 |
| criado_por | int null | FK → users (SET NULL) |
| criado_por_nome | varchar(160) | |
| iniciado_em, pausado_em, concluido_em | timestamptz null | |
| concluido_por_nome | varchar(160) | |
| pausa_min | int | default 0 |
| created_at | timestamptz | |

**maq_pausas** (the polymorphic `ref_tipo/ref_id` is replaced by two FKs)
| column | type | key |
|---|---|---|
| id | int | **PK** |
| chamado_id | int null | FK → maq_chamados (CASCADE) |
| tarefa_id | int null | FK → maq_tarefas (CASCADE) |
| | | CHECK exactly one of chamado_id / tarefa_id is set |
| inicio | timestamptz | INDEX |
| fim | timestamptz null | |
| motivo | motivo_pausa | |
| obs | text | |
| user_id | int null | FK → users (SET NULL) |
| user_name, retomado_por_nome | varchar(160) | |

**maq_config** (single row): id smallint **PK** CHECK id = 1, escala_min int (30, CHECK 16–240), prazo_critica 1 / prazo_alta 3 / prazo_media 7 / prazo_baixa 15 (int, CHECK 1–365).
**maq_config_users** (replaces the JSON arrays): PK (`user_id` FK → users CASCADE, `papel` maq_config_papel)

### 3.8 Tables dropped in v2
`variedades`, `cavacos`, `componentes`, `caixas_vazias`, `app_migrations` (replaced by TypeORM's `migrations` table), and every legacy column listed in SPEC §12.

---

## 4. Routes per module

Prefix `/api` everywhere. **Perm** shows the macro used in the controller: `auth` = logged in, `perm:x` = `permission: 'x'`, `any(a,b)` = `anyPermission`, and **T** = `turno: true` as well.

### health · `modules/health/health.controller.ts`
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /health | — | — |

### auth · `modules/auth/auth.controller.ts` (prefix `/auth`)
| Method | Path | Perm | Service |
|---|---|---|---|
| POST | /auth/login | — | authService.login(email, password) |
| GET | /auth/me | auth | authService.me(user) |
| PUT | /auth/me | auth | authService.updateMe(user, body) |
| GET | /auth/ver-como/perfis | auth (+admin or perfil.ver_como) | authService.listImpersonableRoles() |
| POST | /auth/ver-como/perfil/:id | same | authService.startImpersonation(user, roleId) |
| POST | /auth/ver-como/sair | auth | authService.stopImpersonation(user) |

### roles · `modules/roles/roles.controller.ts`
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /permissions | perm:roles.view | rolesService.catalog() |
| GET | /roles | perm:roles.view | rolesService.list() |
| POST | /roles | perm:roles.manage | rolesService.create(body, user) |
| PUT | /roles/:id | perm:roles.manage | rolesService.update(id, body, user) |
| DELETE | /roles/:id | perm:roles.manage | rolesService.remove(id, user) |

### users · `modules/users/users.controller.ts`
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /users | perm:users.view | usersService.list() |
| POST | /users | perm:users.manage | usersService.create(body, user) |
| PUT | /users/:id | perm:users.manage | usersService.update(id, body, user) |
| DELETE | /users/:id | perm:users.manage | usersService.softDelete(id, justification, user) |

### audit · `modules/audit/audit.controller.ts`
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /audit | perm:audit.view | auditService.search(query) — `auditService.log()` is called by every other service |

### Catalog modules (GET = `auth`, writes = `perm:catalog.manage`)
| Module | Method | Path | Service |
|---|---|---|---|
| units | GET · POST · PUT | /units · /units · /units/:id | list(all) · create (+3 default setores) · update |
| lines | GET · POST · PUT | /lines · /lines · /lines/:id | list · create · update |
| turnos | GET · POST · PUT · DELETE | /turnos(/:id) | list (+users_count) · create · update · remove |
| condicoes | GET · POST · PUT | /condicoes(/:id) | list (+tipos_item) · create · update |
| insumos | GET · POST · PUT | /insumos(/:id) | list(all, classificacao) · create · update |
| setores | GET · POST · PUT · DELETE | /setores(/:id) | list(unit_id) · create · update · remove |
| residuos | GET · POST · PUT · DELETE | /residuos(/:id) | list (+marcas_gordura) · create · update · remove |
| fornecedores | GET · POST · PUT | /fornecedores(/:id) | list (+segmentos, marcas) · create · update |
| products | GET · POST · PUT | /products(/:id) | list (+line_name, components) · create · update |
| catalog | GET | /embalagens · /variedades · /componentes · /cavacos | legacy views over insumos |
| catalog | DELETE | /catalog/:type/:id (`produtos\|fornecedores\|insumos`) | catalogService.removeOrInactivate(type, id) |

### rts · `modules/rts/rts.controller.ts` (prefix `/lancamentos`)
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /my-lines | auth | linesService.listActive() |
| GET | /lancamentos | perm:lancamentos.view | rtsService.list(user, date, status) |
| GET | /lancamentos/responsaveis | perm:lancamentos.view | rtsService.responsibleOptions(user) |
| GET | /lancamentos/operadores | perm:lancamentos.create | rtsService.operatorOptions(user) |
| POST | /lancamentos | perm:lancamentos.create | rtsService.open(body, user) |
| POST | /lancamentos/iniciar-turno/preparar | perm:lancamentos.create | rtsService.prepareShiftStart(body, user) |
| POST | /lancamentos/iniciar-turno | perm:lancamentos.create | rtsService.startShift(body, user) |
| GET | /lancamentos/:id | perm:lancamentos.view | rtsService.detail(id, user) |
| GET | /lancamentos/:id/saldos | perm:lancamentos.view | rtsService.productionStock(id, user) |
| GET | /lancamentos/:id/planejamentos | perm:lancamentos.create | planejamentoService.assumableForRt(id, user) |
| PUT | /lancamentos/:id | any(lancamentos.edit, lancamentos.correct) | rtsService.update(id, body, user) |
| POST | /lancamentos/:id/horario | perm:planning.link | rtsService.adjustTimes(id, body, user) |
| POST | /lancamentos/:id/finalize | perm:lancamentos.finalize | rtsService.finalize(id, body, user) |
| DELETE | /lancamentos/:id | perm:lancamentos.delete | rtsService.remove(id, justification, user) |
| GET | /lancamentos/:id/vinculo | perm:planning.link | planejamentoService.linkOptions(rtId, user) |
| POST | /lancamentos/:id/vincular | perm:planning.link | planejamentoService.linkProduction(rtId, body, user) |
| POST | /lancamentos/:id/vinculo/trocar | perm:planning.link | planejamentoService.switchLink(rtId, body, user) |

### productions · `modules/productions/productions.controller.ts`
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /productions | perm:productions.view | productionsService.list(user, filters) (paginated) |
| POST | /lancamentos/:opId/productions | any(productions.create, lancamentos.correct) **T** | productionsService.create(rtId, body, user) |
| PUT | /productions/:id | any(productions.edit, lancamentos.correct) **T** | productionsService.update(id, body, user) |
| DELETE | /productions/:id | any(productions.delete, lancamentos.correct) **T** | productionsService.remove(id, user) |
| GET · PUT · DELETE | /lancamentos/:opId/draft | perm:productions.create | draftsService.get / save / remove(user, rtId) |

### planejamento · `modules/planejamento/planejamento.controller.ts` (prefix `/planejamento`)
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /planejamento | perm:planning.view | list(from, to, user) |
| POST | /planejamento | perm:planning.manage | create(body, user) |
| PUT | /planejamento/:id | perm:planning.manage | update(id, body, user) |
| PUT | /planejamento/:id/meta | perm:planning.manage | adjustTarget(id, bags_meta, user) |
| PUT | /planejamento/:id/data | perm:planning.manage | changeDate(id, plan_date, justification, user) |
| POST | /planejamento/:id/reabrir | perm:planning.manage | reopen(id, user) |
| POST | /planejamento/:id/status | perm:planning.status | setStatus(id, status, justification, user) |
| GET | /planejamento/:id/rts | perm:planning.view | traceability(id, user) |
| DELETE | /planejamento/:id | perm:planning.manage | remove(id, user) |
| POST | /planejamento/:id/assumir | perm:lancamentos.create **T** | assume(id, op_id, user) |
| POST | /planejamento/:id/finalizar | perm:lancamentos.create | finish(id, user) |
| POST | /planejamento/:id/liberar | perm:lancamentos.create | release(id, user) |

### estoque · `modules/estoque/*` (prefix `/estoque`)
| Sub-module | Method | Path | Perm | Service |
|---|---|---|---|---|
| saldos | GET | /estoque/setores | perm:estoque.view | saldosService.accessibleSetores(user, todos) |
| saldos | GET | /estoque/items | perm:estoque.view | stockLinesService.movableItems(setorId) |
| saldos | GET | /estoque/saldos | perm:estoque.view | saldosService.bySetor(setorId, user) |
| saldos | GET | /estoque/historico | perm:estoque.view | saldosService.history(user) |
| saldos | POST | /estoque/card/edit | perm:estoque.items **T** | saldosService.editLine(body, user) |
| saldos | POST | /estoque/card/delete | perm:estoque.items **T** | saldosService.deleteLine(body, user) |
| moves | GET | /estoque/moves | perm:estoque.view | movesService.byLine(query, user) |
| moves | GET | /estoque/comprovante/:id | perm:estoque.view | movesService.receipt(id, user) |
| moves | POST | /estoque/move | perm:estoque.manage **T** | movesService.manual(body, user) |
| moves | POST | /estoque/transfer | perm:estoque.manage **T** | movesService.transfer(body, user) |
| moves | POST | /estoque/correct | any(estoque.corrigir, estoque.items) **T** | movesService.correctQty(body, user) |
| moves | POST | /estoque/move/:id/trocar-item | any(estoque.corrigir, estoque.items) **T** | movesService.changeItem(id, body, user) |
| moves | POST | /estoque/move/:id/fornecedor | any(estoque.corrigir, estoque.items) **T** | movesService.changeSupplier(id, body, user) |
| moves | PUT | /estoque/moves/:id/custo | perm:custos.lancar | movesService.setPurchaseCost(id, body, user) |
| conferencia | POST | /estoque/conferencia/abrir | any(estoque.conferir, lancamentos.create) | conferenciaService.open(setorId, user) |
| conferencia | POST | /estoque/conferencia/ping | same | conferenciaService.ping(setorId, user) |
| conferencia | POST | /estoque/conferencia/liberar | same | conferenciaService.release(setorId, user) |
| conferencia | PUT | /estoque/conferencia/rascunho | same | conferenciaService.saveDraft(body, user) |
| conferencia | POST | /estoque/conferencia/descartar | same | conferenciaService.discard(setorId, user) |
| conferencia | POST | /estoque/conferencia/ajustar | perm:estoque.conferir_ajuste | conferenciaService.adjust(body, user) |
| conferencia | POST | /estoque/conferencia/finalizar | perm:estoque.conferir | conferenciaService.finish(body, user) |
| resumo | GET | /estoque/resumo | perm:estoque.view | resumoService.forUnit(unitId, user) |
| resumo | GET · PUT | /estoque/resumo/config | perm:estoque.resumo | resumoService.getConfig / saveConfig |
| config | GET | /estoque/config | perm:estoque.config | estoqueConfigService.overview() |
| config | PUT | /estoque/config/setor/:id | perm:estoque.config | estoqueConfigService.saveSetorFields(id, body, user) |
| config | PUT | /estoque/config/descarga | perm:custos.config | estoqueConfigService.saveDescarga(body, user) |
| config | POST | /estoque/config/compradores | perm:custos.config | estoqueConfigService.addBuyer(body, user) |
| config | PUT | /estoque/config/compradores/:id | perm:custos.config | estoqueConfigService.updateBuyer(id, body, user) |
| config | GET | /estoque/compra-cfg | perm:estoque.view | estoqueConfigService.purchaseConfig(setorId, user) |

### custeio · `modules/custeio/*` (prefix `/custos`)
| Sub-module | Method | Path | Perm | Service |
|---|---|---|---|---|
| relatorios | GET | /custos/rt/:opId | perm:custos.view | custoService.forRt(rtId, user) |
| relatorios | GET | /custos/relatorio | perm:custos.view | custoReportService.build(from, to, visao, user) |
| relatorios | GET | /custos/diretos | perm:custos.view | custoService.directOverview(user) |
| compras | GET | /custos/compras | perm:custos.view | comprasService.list(from, to, user) |
| compras | GET | /custos/compras-doc/:id | perm:custos.view | comprasService.byDocument(moveId, user) |
| compras | GET | /custos/documentos | perm:custos.view | comprasService.documents(from, to, user) |
| compras | GET | /custos/pendencias | perm:custos.view | comprasService.pending(desde, user) |
| compras | POST | /custos/frete-documento | perm:custos.lancar | comprasService.splitFreight(body, user) |
| config | GET | /custos/config | perm:custos.view | custeioConfigService.get() |
| config | PUT | /custos/config | perm:custos.config | custeioConfigService.save(body, user) |
| indiretos | POST | /custos/departamentos/sugeridos | perm:custos.config | departamentosService.createSuggested(user) |
| indiretos | POST · PUT | /custos/departamentos(/:id) | perm:custos.config | departamentosService.create / update |
| indiretos | GET | /custos/indiretos | perm:custos.view | indiretosService.list(competencia, unitId, user) |
| indiretos | POST · DELETE | /custos/indiretos(/:id) | perm:custos.config | indiretosService.create / remove |
| preco | GET | /custos/preco | perm:custos.view | precoService.overview(user) |
| preco | PUT | /custos/preco/linha/:lineId | perm:custos.config | precoService.saveLine(lineId, body, user) |
| preco | PUT | /custos/preco/produto/:id | perm:custos.config | precoService.saveProduct(id, body, user) |

### manutencao · `modules/manutencao/*` (prefix `/manutencao`, perms shortened: `atender` = `manutencao.atender`, …)
| Sub-module | Method | Path | Perm | Service |
|---|---|---|---|---|
| config | GET | /manutencao/ref | any(view, abrir, atender, cadastros, config) | refService.lists(user) |
| maquinas | GET | /manutencao/maquinas | any(cadastros, view) | maquinasService.list(all, user) |
| maquinas | POST · PUT · DELETE | /manutencao/maquinas(/:id) | cadastros | create / update / removeOrInactivate |
| maquinas | POST | /manutencao/maquinas/:id/funcionando | atender | maquinasService.setRunning(id, user) |
| causas | GET | /manutencao/causas | any(config, view) | causasService.list(all) |
| causas | POST · PUT · DELETE | /manutencao/causas(/:id) | config | create / update / removeOrInactivate |
| pecas | GET | /manutencao/pecas | any(cadastros, view) | pecasService.list(all) |
| pecas | POST · PUT · DELETE | /manutencao/pecas(/:id) | cadastros | create / update / removeOrInactivate |
| config | GET · PUT | /manutencao/config | config | maqConfigService.get / save |
| chamados | GET | /manutencao/chamados | view | chamadosService.list(query, user) |
| chamados | GET | /manutencao/meus-chamados | abrir | chamadosService.mine(user) |
| chamados | GET | /manutencao/chamados/:id | any(view, abrir) | chamadosService.detail(id, user) |
| chamados | POST | /manutencao/chamados | abrir | chamadosService.open(body, user) |
| chamados | POST | /manutencao/chamados/:id/confirmar | atender | confirm(id, body, user) |
| chamados | POST | /manutencao/chamados/:id/iniciar | atender | start(id, user) |
| chamados | POST | /manutencao/chamados/:id/urgencia | atender | setUrgency(id, urgencia, user) |
| chamados | POST | /manutencao/chamados/:id/pausar | atender | pause(id, body, user) |
| chamados | POST | /manutencao/chamados/:id/retomar | atender | resume(id, user) |
| chamados | POST | /manutencao/chamados/:id/finalizar | atender | finish(id, body, user) |
| chamados | POST | /manutencao/chamados/:id/cancelar | any(abrir, atender, gerenciar) | cancel(id, motivo, user) |
| chamados | PUT | /manutencao/chamados/:id | any(corrigir, gerenciar) | correct(id, body, user) |
| chamados | POST | /manutencao/chamados/:id/reabrir | gerenciar | reopen(id, motivo, user) |
| chamados | POST | /manutencao/chamados/:id/excluir | gerenciar | remove(id, justificativa, user) |
| painel | GET | /manutencao/painel | view | painelService.board(unitId, user) |
| painel | GET | /manutencao/alertas | auth | painelService.alerts(user) |
| painel | GET | /manutencao/inicio | any(view, atender, agenda) | painelService.home(user) |
| painel | GET | /manutencao/pausas | view | painelService.pauseReport(query, user) |
| agenda | GET | /manutencao/agenda/usuarios | agenda | agendaService.assignableUsers() |
| agenda | GET | /manutencao/tarefas | agenda | agendaService.list(query, user) |
| agenda | POST | /manutencao/tarefas | agenda | agendaService.create(body, user) |
| agenda | PUT | /manutencao/tarefas/:id | gerenciar | agendaService.update(id, body, user) |
| agenda | PUT | /manutencao/tarefas/:id/corrigir | any(corrigir, gerenciar) | agendaService.correct(id, body, user) |
| agenda | GET | /manutencao/tarefas/:id/pausas | agenda | agendaService.pauses(id) |
| agenda | DELETE | /manutencao/tarefas/:id | gerenciar | agendaService.remove(id, escopo, user) |
| agenda | POST | /manutencao/tarefas/:id/assumir | agenda | agendaService.assume(id, user) |
| agenda | POST | /manutencao/tarefas/:id/situacao | agenda | agendaService.transition(id, body, user) |

### dashboard · `modules/dashboard/dashboard.controller.ts`
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /inicio | auth | dashboardService.home(user) |
| GET | /dashboard | perm:dashboard.view | dashboardService.dashboard(query, user) |
| GET · PUT | /dashboard/prefs | perm:dashboard.view | preferencesService.getDashboard / saveDashboard |
| GET | /painel | perm:lancamentos.view | dashboardService.productionPanel(user) |
| GET · PUT | /painel/prefs | perm:lancamentos.view | preferencesService.getPainel / savePainel |

### reports · `modules/reports/reports.controller.ts`
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /reports/:type (`dia\|produto_linha\|operador_turno\|perdas\|consumo`) | perm:reports.view | reportsService.production(type, query, user) |
| GET | /estoque/report | perm:reports.view | reportsService.stock(query, user) |

### search · `modules/search/search.controller.ts`
| Method | Path | Perm | Service |
|---|---|---|---|
| GET | /search?q= | auth | searchService.global(q, user) |

### Removed
`POST /auth/create-user-unsafe` and the legacy static UI.

---

## 5. Wiring (`src/app.ts`)

```text
new Elysia({ prefix: '/api' })
  .use(cors(corsConfig))
  .use(errorPlugin)
  .use(healthController)
  .use(authController)
  .use(rolesController).use(usersController).use(auditController)
  .use(unitsController).use(linesController).use(turnosController).use(condicoesController)
  .use(insumosController).use(productsController).use(fornecedoresController)
  .use(setoresController).use(residuosController).use(catalogController)
  .use(rtsController).use(productionsController).use(planejamentoController)
  .use(estoqueController)        // stock-lines, moves, saldos, conferencia, resumo, config
  .use(custeioController)        // config, compras, indiretos, preco, relatorios
  .use(manutencaoController)     // maquinas, pecas, causas, chamados, agenda, painel, config
  .use(dashboardController).use(reportsController).use(searchController)
```

Cross-module service calls (one direction only, no cycles):

```text
productions ─▶ estoque.moves (baixa_producao, gordura_vazia, entrada_producao)
rts ─────────▶ productions, planejamento, estoque.conferencia
planejamento ▶ estoque.moves (entrada_producao on endExecution)
manutencao.chamados ▶ estoque.moves (baixa_manutencao / estorno_manutencao)
custeio ─────▶ reads stock_moves / productions (read-only repositories)
every service ▶ audit.log()
```

---

## 6. Moving the data from the old DB

1. Create the v2 schema: `bun run migration:run`.
2. Run `database/import/*.ts` against the old DB (`OLD_DATABASE_URL`), in FK order:
   1. roles, role_permissions
   2. turnos, units, lines
   3. users, user_units, user_setores
   4. condicoes (split `tipos` into the array)
   5. insumos, products, product_components
   6. fornecedores (split `segmentos` into rows; copy `fornecedor_marcas`)
   7. setores, residuos (split `marcas` into rows)
   8. ops → rts; op_counters → rt_counters; op_conferencias → rt_conferencias
   9. productions, production_consumptions, materia_prima → production_materias_primas, production_drafts
   10. planejamentos (`op_id` → `rt_id`)
   11. **stock_moves**: build `stock_lines` from the distinct key tuples first, then insert the moves with `stock_line_id`. Copy stock_conferencias and stock_line_checks.
   12. est_descarga, est_compradores, cus_*
   13. maq_* (`linhas` JSON → maq_maquina_linhas; `ref_tipo/ref_id` → chamado_id/tarefa_id; maq_config JSON → maq_config_users)
   14. deletion_audit → audit_logs, dashboard_prefs → user_preferences
3. **Keep the original ids** (insert with `OVERRIDING SYSTEM VALUE`, then reset the identity sequences). Old ids are referenced in codes and URLs.
4. Conversions:
   - `0/1` → boolean;
   - `'YYYY-MM-DD'` → date and `'HH:MM'` → time; empty strings → NULL;
   - `deleted=1` → `deleted_at = now()`, and restore the email from the `excluido-{id}-` prefix.
5. Before adding the FK constraints, null or report the orphans. The old DB had no FKs, so dangling ids may exist.
