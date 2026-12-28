# MIGRATION.md — Mr.Cook Produção backend v2

Spec for rebuilding the backend from scratch. It describes **what the system does**: the data model, the rules, the permissions and the HTTP API. It does not describe how the old code did it.

Source analysed: `../mrcook-producao-backend` (v0.4.0, Express + TypeORM `EntitySchema` + PostgreSQL, about 6.8k lines of TypeScript).
Consumer: `../mrcook-producao-frontend` (Next.js). It calls the routes in §13, so keeping paths and response shapes avoids a frontend rewrite.

> Business vocabulary is Brazilian Portuguese and is kept in names (tables, enums, messages). See the glossary in §3.
> User-facing error messages are in Portuguese, returned as `{ "error": "..." }`.

---

## Table of contents

1. [Stack, runtime and environment](#1-stack-runtime-and-environment)
2. [Global conventions](#2-global-conventions)
3. [Glossary](#3-glossary)
4. [Modules overview](#4-modules-overview)
5. [Data model](#5-data-model)
6. [Enumerations and fixed lists](#6-enumerations-and-fixed-lists)
7. [Permissions and roles](#7-permissions-and-roles)
8. [Authentication, session and data scope](#8-authentication-session-and-data-scope)
9. [Cross-cutting rules](#9-cross-cutting-rules)
10. [Domain rules by module](#10-domain-rules-by-module)
11. [Bootstrap and seed](#11-bootstrap-and-seed)
12. [Migrating the existing database](#12-migrating-the-existing-database)
13. [HTTP API reference](#13-http-api-reference)
14. [Known problems to fix in v2](#14-known-problems-to-fix-in-v2)
15. [Deployment](#15-deployment)

---

## 1. Stack, runtime and environment

### Current stack (for reference)
- Node 20, Express 4, TypeScript (non-strict), TypeORM 0.3 with `synchronize: true` (no migrations), `pg`.
- Auth: `jsonwebtoken` + `bcryptjs` (cost 10).
- Process: pm2 (`dist/server.js`) or Docker (node:20-slim). Behind Nginx with HTTPS on a VPS.
- Frontend is a separate Next.js app. CORS is restricted to its origin.

### Recommended for v2
- Keep PostgreSQL. Use **real migrations** (Prisma / Drizzle / Knex / TypeORM migrations). Do not use `synchronize`.
- Use strict TypeScript, request validation (zod or similar) and a service/repository layering.
- Keep the API under `/api`.

### Environment variables

| Var | Default | Notes |
|---|---|---|
| `PORT` | `3001` | |
| `DATABASE_URL` | — | `postgres://user:pass@host:5432/db`. Takes precedence over the `PG*` variables. |
| `PGHOST` / `PGPORT` / `PGUSER` / `PGPASSWORD` / `PGDATABASE` | localhost / 5432 / postgres / postgres / mrcook | Used when `DATABASE_URL` is absent. |
| `PGSSL` | `false` | `true` → `ssl: { rejectUnauthorized: false }` |
| `JWT_SECRET` | dev fallback | **Must be required in prod** (fail at boot if missing). |
| `JWT_EXPIRES` | `8h` | Normal session token lifetime. |
| `ADMIN_NAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Administrador / admin@mrcook.com.br / mrcook123 | First admin, created on first boot. The email is lower-cased. |
| `SEED_DEMO` | `true` | Inserts demo RT/productions/stock. Use `false` in prod. |
| `CORS_ORIGIN` | `*` | Comma-separated list. A trailing `/` is stripped. `*` or empty allows all. |
| `ALLOW_UNSAFE_USER_CREATE` | unset | `1` enables `POST /api/auth/create-user-unsafe`. **Drop this route in v2.** |
| `SERVE_LEGACY_UI` | `true` | Old transition flag that served a static `public/`. **Drop in v2.** |

---

## 2. Global conventions

### Time zone
- **Everything is Brasília time (`America/Sao_Paulo`)**, whatever the server time zone (the VPS runs UTC).
- The old code set `process.env.TZ` before any import and opened PG sessions with `-c timezone=America/Sao_Paulo`. v2 needs the same behaviour: "today", `HH:MM` now, RT codes and `to_char(timestamptz)` must all resolve in São Paulo time.

### Dates and times
- Business dates are stored as **TEXT `YYYY-MM-DD`**: `op_date`, `end_date`, `plan_date`, `move_date`, `data`, `competencia` (`YYYY-MM`).
- Wall-clock times are stored as **TEXT `HH:MM`** (00:00–23:59): `start_time`, `end_time`, `hora`, turnos.
- Audit timestamps are `timestamptz` (`created_at`, `aberto_em`, ...).
- v2 may switch to `date`/`time` columns, but **the API must keep returning the same string formats**.
- **The week runs Sunday→Saturday** (Mr.Cook week). Dashboards, cost weeks and reports use it.

### Generated codes
| Entity | Format | Rule |
|---|---|---|
| RT (`ops.code`) | `RT-YYYYMMDD-NNN` | Per-day sequence from `op_counters` (`op_date` PK, `last_seq`). Reserved inside the transaction. The code never changes, even if the RT date is edited. |
| Legacy RT codes | `LP-…` / `RP-…` | Shown as `RT-…` (display-only rewrite; the DB row is untouched). Search also matches on the rewritten form. |
| Planejamento | `PL-dd/mm/aa-NNN` | Day of `plan_date` at creation + (max existing suffix for that prefix) + 1. The code never changes when the date changes. |
| Chamado | `CH-00001` | `'CH-' + id.padStart(5,'0')`, written right after insert. |
| Product | `PRD-001` | Auto when blank: `PRD-` + (count(products)+1) padded to 3. |
| Comprovante | `000123` | stock_move id padded to 6. |

### Error format and status codes
- Body: `{ "error": "<message pt-BR>", ...extra }`.
- `400` validation, `401` not authenticated / invalid token, `403` missing permission (`{ error, need: "<perm key>" }`), `404` not found, `409` conflict (state changed, duplicate, turno required, lock).
- The global error handler maps:
  - JSON parse error → 400 `Dados enviados em formato inválido.`
  - body too large → 413 `Dados enviados grandes demais.`
  - PG `22P02`, `22003`, `22007`, `22008` (bad number or date) → 400 `Dado inválido no pedido (número ou data).`
  - unique violation `23505` → mapped per route to 409 with a specific message.
  - anything else → 500 `Erro interno no servidor.` and logged.
- Some 409s carry flags the frontend reads: `turno_obrigatorio`, `need_rt`, `need_choice` + `ops[]`, `open_op_id`, `precisa_confirmar`.

### Numbers
- Quantities and kg are `double precision`. Compare with an epsilon of `1e-9`. Corrections round to 6 decimals.
- Money is `double precision` (R$, **without taxes**). Responses round with `r2` (2 decimals) and `r4` (4 decimals).
- `COUNT` returns int8. The old code parsed it to Number. v2 must also return numbers, not strings.

### Booleans
- Stored as `int 0/1` everywhere (`active`, `is_system`, `registra`, ...). The API returns real booleans.
- v2 should use `boolean` columns and convert during data migration.

### Lists separated by `|`
Stored as text joined with `|`: `fornecedores.segmentos`, `condicoes.tipos`, `residuos.marcas`. Use arrays or join tables in v2.

---

## 3. Glossary

| PT term | Meaning |
|---|---|
| **RT** (Relatório de Turno), table `ops` | A shift report. One operator's shift; it holds several productions. Also called "lançamento". |
| **Produção** (`productions`) | One production run inside an RT: product + line + fardos produced + consumptions. |
| **Fardo** (FD) | Finished bale/pack of product. `kg = fardos × products.peso_fardo`. |
| **Insumo** | Input material. `classificacao`: `materia_prima` (potato), `cavaco` (wood chips, quality-only), `componente` (fat, salt, seasoning…). |
| **Batata / Matéria-prima / Variedade** | Potato raw material (insumo `materia_prima`), consumed in sacks (SC). |
| **Gordura** | Frying fat (insumo with `uso_rendimento='gordura'`), consumed in boxes (CX). |
| **Cavaco** | Wood chips for the furnace. Quality is evaluated once per RT; no stock. |
| **Resíduo / Caixa vazia** | Waste items. Every fat box consumed produces an empty box that enters the waste stock. |
| **Condição** | Condition attribute of a stock line (potato grade such as LX/Miúda, or the finishing state of an empty box). |
| **Marca** | Brand of a component, registered per supplier and item. |
| **Unidade** (`units`) | Factory/plant. |
| **Linha** (`lines`) | Production line (1ª Linha, 2ª Linha). |
| **Turno** | Work shift (name, start, end). |
| **Estoque / Setor** (`setores`) | A stock location inside a unit, with a `tipo`. |
| **Linha de saldo** | Balance line = item + attributes (marca, fornecedor, condição, tamanho, product line). |
| **Conferência** | Physical stock count. |
| **Iniciar Turno** | Start-of-shift flow: identify yourself, count stock, open the RT. |
| **Planejamento** | Production plan: product, date, target in fardos. An operator "assumes" it inside an RT. |
| **Encarregado** (formerly "Operador") | Shop-floor shift lead. |
| **Gestor** / **Supervisor** | Manager role. "Supervisor" is the newer name of "Gestor". |
| **Mecânico** | Maintenance mechanic role. |
| **Chamado** | Maintenance ticket for a machine. |
| **Máquina / Peça / Componente** | Machine / spare part / part linked to a machine. |
| **Agenda / Tarefa / Evento** | Maintenance calendar: tasks (with status) and events (no status). |
| **Custeio** | Cost accounting module. |
| **Compra** | Purchase entry in stock (carries unit value, freight, document no.). |
| **Descarga / Comissão** | Unloading fee and buyer commission per unit purchased. |
| **Custos indiretos** | Monthly indirect costs per department, allocated by kg or fardos. |
| **Rendimento** | Yield. Batata = kg produced ÷ sacks. Gordura = kg of fat ÷ kg produced. |
| **Auditoria** | Audit log of user actions (table `deletion_audit`, a historical name). |

---

## 4. Modules overview

| Module | Purpose |
|---|---|
| Auth / Meu Perfil | Login, me, change own name/password, "view as role". |
| Administração | Users, roles (perfis) with a permission matrix, audit log. |
| Cadastros (catalog) | Units, lines, turnos, condições, insumos, products, suppliers + brands, stocks (setores), resíduos. |
| Produção / Lançamentos | RT lifecycle, Iniciar Turno, productions, drafts, linking productions to plans, dashboards (Início, Painel, Dashboard), reports. |
| Planejamento | Plans, assume/finish/release, status, traceability. |
| Estoque | Append-only stock ledger, balances, moves, transfers, corrections, counts (conferência), summary, report, configuration. |
| Custeio | Purchase costing, RT cost, indirect costs, pricing, pending items, reports. |
| Manutenção | Machines, parts, causes, tickets (chamados) with pause/escalation, calendar (agenda), alerts, parts stock. |
| Busca | Global search. |

---

## 5. Data model

Notation: `pk` = serial int primary key. Unless noted, text defaults to `''` and is nullable. `ts` = `timestamptz default now()`. `bool` is stored as int 0/1 today.

### 5.1 Access control

**roles**
| col | type | notes |
|---|---|---|
| id | pk | |
| name | text not null | **unique** |
| description | text '' | |
| is_system | bool 0 | 1 = Administrador. Gets every permission, cannot be restricted or deleted. |
| created_at | ts | |

**role_permissions**: PK (`role_id`, `permission_key`). `permission_key` is a string from the catalog in §7.

**users**
| col | type | notes |
|---|---|---|
| id | pk | |
| name | text not null | |
| email | text not null | **unique**, lower-cased |
| password_hash | text not null | bcrypt |
| role_id | int null | → roles |
| active | bool 1 | inactive users cannot log in |
| deleted | bool 0 | soft delete; the email is renamed to `excluido-{id}-{email}` |
| turno_id | int null | → turnos (default shift) |
| created_at | ts | |

**user_lines** (`user_id`,`line_id`) PK. Currently **not enforced** (`allowedLineIds()` returns null).
**user_units** (`user_id`,`unit_id`) PK. An empty set means all units.
**user_setores** (`user_id`,`setor_id`) PK. An empty set means every stock of the user's units.

**dashboard_prefs**: `user_id` PK, `config` text (JSON). It holds the Dashboard config plus the key `painel: { cards: string[] }`.

**deletion_audit** (the audit log for **every** user action, not only deletions)
| col | type |
|---|---|
| id | pk |
| entity | text not null (module key, e.g. `lancamento`, `estoque`, `cadastro:produtos`, `manutencao:chamados`, `custos:config`) |
| entity_code | text (record label: RT code, item name, …) |
| action | text (e.g. `Criação`, `Edição`, `Exclusão`, `Entrada manual`) |
| details | text (the `Field: before → after · …` diff) |
| justification | text not null ('' when none) |
| user_id, user_name | int, text |
| created_at | ts |

### 5.2 Catalog

**units**: id, name **unique**, active, `resumo_estoque` text (JSON with the Stock Summary indicators; null means the default; see §10.6).
**lines**: id, name **unique**, active.
**turnos**: id, name **unique**, start_time 'HH:MM', end_time, active.
**condicoes**: id, name **unique**, active, `tipos` text (`batata|componente|fardo|residuo|peca` joined with `|`), `codigo` text (`sem_acabamento` = condition given automatically to empty boxes created by an RT).

**insumos**
| col | type | notes |
|---|---|---|
| id | pk | |
| name | text not null | |
| classificacao | text 'componente' | `materia_prima` \| `cavaco` \| `componente` |
| uso_rendimento | text 'nao' | `nao` \| `batata` \| `gordura` (gordura drives yield and the empty-box flow) |
| tipo_embalagem | text | unit-of-measure name (see EMBALAGENS) |
| sigla | text | derived from tipo_embalagem |
| peso | double 0 | kg per unit (sack/box) |
| so_qualidade | bool 0 | 1 for cavaco: no stock, no unit, no weight |
| active | bool 1 | |
| variedade_marca, condicao, fornecedor_id | legacy | always cleared now (brand and condition live on the stock line) |
| legacy_type, legacy_id | legacy | **unique**(legacy_type, legacy_id); maps old variedades/componentes |
| created_at | ts | |

Rules: `cavaco` forces `so_qualidade=1`, `tipo_embalagem=''`, `peso=0`. A `materia_prima` that is not quality-only **requires** a unit of measure. Insumo unit: `null` when so_qualidade; MP → `sigla || 'SC'`; otherwise `sigla || 'UN'`.

**products**: id, name **unique**, active, line_id (→ lines; **required for use**), peso_fardo (kg), codigo, peso_bruto/peso_liquido (unused).
**product_components**: PK (product_id, insumo_id), component_id (legacy). The list of insumos used by the product. Used for "the product uses fat" in fat cost sharing.

**fornecedores**: id, name, obs, active, created_at, `segmentos` text (`|`-joined: `Batata`, `Cavaco`, `Granel`, `Peças`, or a component name), doc (legacy, hidden).
**fornecedor_marcas**: id, fornecedor_id, insumo_id (components only), name. A brand a supplier provides for one item.

**setores** (stocks)
| col | type | notes |
|---|---|---|
| id | pk | |
| unit_id | int not null | **unique**(unit_id, name) |
| name | text not null | |
| tipo | text | `producao` (insumos), `processo` (fardos/produtos), `residuos`, `manutencao` (peças) |
| active | bool 1 | |
| recebe_producao | bool 0 | the one `processo` stock per unit that receives RT fardos |
| recebe_caixas | bool 0 | the one `residuos` stock per unit that receives RT empty boxes |
| registra | bool 1 | 0 = "locked" stock (e.g. Empacotamento): no balance or history, only a transfer destination |
| config | text JSON | see §10.6 setorConfig |

**residuos**: id, name, unidade_medida ('CX'), insumo_gordura_id (legacy link), marcas (`|` brands of fat whose empty box becomes this item; one brand → only one active residuo), outras_marcas (bool; at most one active item receives "no brand / other brands"), active, created_at.

Legacy, unused tables to drop: `variedades`, `cavacos`, `componentes`, `caixas_vazias`.

### 5.3 Production (RT)

**ops** (RT)
| col | type | notes |
|---|---|---|
| id | pk | |
| code | text not null | `RT-YYYYMMDD-NNN` |
| op_date | text not null | Start date (editable via `/horario`) |
| end_date | text | End date (the next day for night shifts) |
| start_time, end_time | text 'HH:MM' | start = now at creation; end = now at finalize |
| unit_id | int | |
| turno_id | int | |
| shift | text | denormalised turno name |
| responsible_user_id | int | **one open RT per responsible user** |
| status | text 'andamento' | `andamento` \| `concluida` |
| eq_escalados, eq_presentes, eq_faltas, eq_atrasos | int | crew, filled at finalize |
| eq_motivo | text | |
| ocorrencias | text | comma-joined list (see OCORRENCIAS) |
| ocorrencia_outro, ocorrencias_obs | text | |
| cav_insumo_id, cav_fornecedor_id, cav_qualidade, cav_obs | | cavaco of the shift (quality only) |
| created_at | ts | |

Index: `idx_ops_date(op_date)`.

**op_counters**: `op_date` text PK, `last_seq` int.

**productions**
| col | type | notes |
|---|---|---|
| id | pk | |
| op_id | int not null | index |
| line_id, product_id | int | line always comes from the product (or from the plan) |
| planejamento_id | int null | null = manual production; index |
| responsible_user_id, operator_name | | operator who registered it; admins (`can_locked`) may set it |
| turno_id, shift | | from the responsible user's turno at creation |
| bags | int 0 | fardos |
| kg | double | `bags × peso_fardo` (computed server-side) |
| start_time, end_time | text HH:MM | start defaults to now; end may be blank; end ≠ start; end < start means it crossed midnight |
| perda | double | loss (kg) |
| obs | text | |
| gordura, sal, tempero, cavaco, metabisulfito | double | **legacy**, unused |
| ocorrencias…, eq_* | | **legacy**, moved to the RT; kept on edit when absent |
| created_at | ts | |

**production_consumptions**: id, production_id, insumo_id, qty, `marca`, `forn_id` (the balance line it was taken from), component_id (legacy).

**materia_prima** (one or more potato lines per production): id, production_id (index), insumo_id, fornecedor_id, data_entrada (text), qualidade (`Excelente|Boa|Regular|Ruim`, required when qty>0), obs, qtd_sacos (double), condicao_id, marca (always ''), variedade_id (legacy).

**production_drafts**: id, user_id, op_id, payload (JSON text), updated_at. **unique**(user_id, op_id).

**op_conferencias** (snapshot of the start-of-shift count saved on the RT): id, op_id, setor_id, setor_name, tipo (`insumos`|`fardos`), conferido_por, conferido_em ts, linhas (JSON array of counted lines), obs.

### 5.4 Planning

**planejamentos**
| col | type | notes |
|---|---|---|
| id | pk | |
| code | text | `PL-dd/mm/aa-NNN` |
| plan_date | text not null | |
| product_id | int | line is copied from the product |
| line_id | int | |
| insumo_id | int | potato variety (optional); `variedade_id` is the legacy fallback |
| unit_id | int null | null = visible to everyone |
| bags_meta | double | target in fardos (>0) |
| kg_meta | double | `bags_meta × peso_fardo` |
| status | text 'planejado' | **stored** values: `planejado`, `incompleto`, `concluido`. The rest are computed (§10.3). |
| op_id | int | RT of the current or last execution |
| assumed_by | int | operator currently executing (non-null = running) |
| assumed_turno_id | int | |
| parent_id | int | unused |
| obs, created_by, created_at | | |

### 5.5 Stock

**stock_moves**: append-only ledger. Balance = Σ(entrada) − Σ(saida).
| col | type | notes |
|---|---|---|
| id | pk | |
| item_kind | text not null | `insumo` \| `produto` \| `residuo` \| `peca` |
| item_id | int not null | |
| line_id | int | product line (only for `produto`) |
| marca | text '' | components only |
| forn_id | int | components only (supplier of the item) |
| condicao_id | int | potato, or any type allowed by the condition's `tipos` |
| tamanho | text '' | resíduos only: `G`/`M`/`P` |
| unit_id, setor_id | int | location |
| kind | text not null | `entrada` \| `saida` |
| tipo | text 'manual' | see STOCK MOVE TIPOS |
| qty | double | always > 0 |
| move_date | text | business date |
| user_id, user_name | | |
| op_id, production_id | | links to the RT/production that generated it |
| motivo | text | free text / label |
| motivo_tipo | text | `compra`/`devolucao`/`ajuste`/`outro` (entrada); `consumo`/`venda`/`perda`/`ajuste`/`devolucao_forn`/`outro` (saida) |
| obs | text | |
| orig_kind, orig_unit_id, orig_setor_id, orig_forn_id, orig_text | | source of an entrada (`setor`/`unidade`/`fabrica`/`fornecedor`/`producao`/`outro`) |
| dest_kind, dest_unit_id, dest_setor_id, dest_forn_id, dest_text | | destination of a saída (`setor`/`unidade`/`fornecedor`/`outro`/`venda`) |
| transfer_id | bigint | links the two legs of a transfer (= id of the saída leg) |
| correcao_de | int | correction rows point to the original move |
| valor_unit | double null | purchase unit price (R$ per stock unit, no taxes) |
| frete | double null | freight of this line (R$ total) |
| doc_num | text | ERP document no. (required on Compra) |
| comprador_id, comprador_nome | | buyer (when the item requires a commission) |
| descarga_unit, comissao_unit | double null | R$ per unit, frozen at purchase time |
| created_at | ts | |

Index: `idx_stock_item(item_kind, item_id)`. v2 should add `(setor_id, item_kind, item_id)`, `(production_id)`, `(op_id)`, `(correcao_de)`, `(transfer_id)`.

**stock_conferencias** (one open count per stock): id, setor_id, rascunho (bool), linhas (JSON), obs, started_by, started_by_name, started_at, updated_by_name, updated_at, lock_user_id, lock_user_name, lock_until (timestamptz). The row is deleted when the count is finalized (no history).

**stock_line_checks** ("last count" per balance line): id, setor_id, item_kind, item_id, line_id, marca, forn_id, condicao_id, tamanho, checked_at, user_name, diferenca, ajustado.

### 5.6 Costing

**est_descarga**: id, unit_id, item_kind ('insumo'), item_id, `valor` (R$ unloading per unit; null = not paid), `comissao` (bool; 1 = the purchase requires a buyer). **unique**(unit_id, item_kind, item_id).
**est_compradores**: id, user_id **unique**, comissao (R$ per unit), active, created_at.
**cus_config** (single row): metodo (`semanal`|`medio`), semanas (1–26, default 4), rateio (`kg`|`fardos`), indiretos (bool 1), alerta_pct (0–500; 0 = off).
**cus_departamentos**: id, name **unique**, line_id (null = all lines), active.
**cus_indiretos**: id, unit_id, departamento_id, competencia `YYYY-MM`, descricao, valor, user_name, created_at. Index (competencia, unit_id).
**cus_preco_linha**: id, line_id **unique**, impostos %, despesas %, margem %.
**cus_preco_produto**: id, product_id **unique**, preco_atual (R$ per fardo, nullable).

### 5.7 Maintenance

**maq_maquinas**: id, unit_id not null, setor_id (must belong to the same unit), name (unique per unit, case-insensitive), codigo, linhas (JSON array of line ids), horas_iniciais (≥0), obs, active, created_at, situacao (`funcionando`|`parada`), parada_desde ts.
**maq_causas**: id, name (unique, case-insensitive; "Outro" is reserved), active.
**maq_pecas**: id, name (unique ci), codigo (unique ci when set), unidade_medida (`UN PC JG KIT M KG L CX PAR`), active, created_at.
**maq_peca_vinculos**: id, peca_id, maquina_id. **unique**(peca_id, maquina_id). Parts linked to a machine = the machine's "componentes".
**maq_peca_minimos**: id, peca_id, setor_id (stock of tipo `manutencao`), minimo. **unique**(peca_id, setor_id).
**maq_chamados**
| col | notes |
|---|---|
| id, codigo (`CH-00001`) | |
| unit_id, maquina_id, peca_id | peca_id = machine component (must be linked) |
| situacao | machine state at opening: `parada` \| `funcionando` |
| urgencia | `baixa` \| `media` \| `alta` \| `critica` (parada ⇒ critica) |
| descricao | ≤2000 |
| status | `aberto` → `confirmado` → `em_atendimento` ⇄ `pausado` → `finalizado`; or `cancelado` |
| parada_inicio | when the machine stopped (as reported by the opener) |
| aberto_por, aberto_por_nome, aberto_em | |
| confirmado_por, confirmado_por_nome, confirmado_em | |
| inicio_por_nome, inicio_em | |
| finalizado_por_nome, finalizado_em | |
| mecanico_id | current mechanic |
| causa_id / causa_outro, servico, parada_min, situacao_final, obs_final | filled at finish |
| escalado_em | set once when unconfirmed beyond `escala_min` |
| cancelado_motivo | |
| prazo_dias | deadline in calendar days from opening |
| pausado_em, pausa_min | current pause start; accumulated closed pause minutes |

Indexes: status, maquina_id, aberto_por.

**maq_chamado_eventos**: id, chamado_id (idx), evento (text), user_id, user_name, em ts, obs. Timeline.
**maq_chamado_pecas**: id, chamado_id (idx), peca_id, setor_id, qty, move_id (→ stock_moves `baixa_manutencao`).
**maq_tarefas**: id, tipo (`tarefa`|`evento`), titulo, descricao, data (start, YYYY-MM-DD; idx), hora, hora_fim, importancia (`alta|media|baixa`; tasks only), status (`pendente|andamento|pausada|concluida`), destino (`usuario|perfil|todos`), responsavel_id, responsavel_nome, unit_id (from the machine), maquina_id, serie_id (idx; id of the first occurrence), repeticao (`diaria|semanal|mensal`), criado_por, criado_por_nome, created_at, concluido_em, concluido_por_nome, prazo_dias, iniciado_em, pausado_em, pausa_min.
**maq_pausas**: id, ref_tipo (`chamado`|`tarefa`), ref_id, inicio ts, fim ts null, motivo, obs, user_id, user_name, retomado_por_nome.
**maq_config** (single row): responsaveis_alt (JSON user ids), alerta_compra_users (JSON user ids), escala_min (16–240, default 30), prazos (JSON `{critica,alta,media,baixa}` days; defaults 1/3/7/15).

### 5.8 Infra
**app_migrations**: name PK, applied_at. Tracks the old one-off data migrations (§12).

---

## 6. Enumerations and fixed lists

```text
QUALIDADES          = Excelente | Boa | Regular | Ruim               (potato & cavaco quality)
OCORRENCIAS         = Parada de Máquina | Problema Mecânico | Falta de Batata | Falta de Embalagem | Qualidade | Outro
OCORRENCIAS_RT      = OCORRENCIAS + "Sem ocorrências"   (exclusive with others; "Outro" requires text)
EMBALAGENS (UoM)    = Saco/SC, Fardo/FD, Caixa/CX, Pacote/PCT, Unidade/UND, Quilograma/KG, Metro cúbico/m³
CLASSIFICACAO       = materia_prima | cavaco | componente
USO_RENDIMENTO      = nao | batata | gordura
ESTOQUE_TIPOS       = producao (insumos) | processo (produtos/fardos) | residuos | manutencao (peças)
ALLOWED_KINDS       = producao→[insumo], processo→[produto], residuos→[residuo], manutencao→[peca]
ITEM_KIND           = insumo | produto | residuo | peca   (labels: Insumo, Produto Produzido, Resíduo, Peça)
TIPOS_ITEM (condição scope) = batata, componente, fardo, residuo, peca
TAMANHOS (resíduo)  = G | M | P
STOCK MOVE TIPOS    = manual (Lançamento Manual) | outro | baixa_producao | gordura_vazia | entrada_producao
                      | transferencia | correcao | ajuste (Admin balance edit) | conferencia | baixa_manutencao | estorno_manutencao
MOTIVOS entrada     = compra | devolucao | ajuste | outro      (labels: Compra, Devolução, Ajuste/Inventário, Outro)
MOTIVOS saida       = consumo | venda | perda | ajuste | devolucao_forn | outro
PONTAS_ENTRADA      = fornecedor | unidade | producao | outro    (+ legacy 'fabrica', 'setor')
PONTAS_SAIDA        = setor | unidade | fornecedor | outro | venda   (venda requires text; not in the default set)
SEGMENTOS_FIXOS     = Batata | Cavaco | Granel | Peças   (+ component names from insumos)
RT status           = andamento | concluida
Plan status         = planejado | assumido | producao | parcial | incompleto | concluido   (+ meta_result: atingida | sobra | nao_atingida)
Chamado status      = aberto | confirmado | em_atendimento | pausado | finalizado | cancelado
                      labels: Aberto, Confirmado, Atendimento iniciado, Pausado, Concluído, Cancelado
URGENCIAS           = baixa | media | alta | critica   (sort weight critica 0 … baixa 3)
MOTIVOS_PAUSA       = peca:"Aguardando peça" | outro_chamado:"Atender outro chamado ou tarefa" | fim_turno:"Fim do turno" | outro:"Outro"(text required)
Tarefa status       = pendente | andamento | pausada | concluida
IMPORTANCIAS        = alta | media | baixa
REPETICOES          = diaria:"Todo dia" | semanal:"Toda semana" | mensal:"Todo mês"
UNIDADES (peças)    = UN PC JG KIT M KG L CX PAR
Alert nivel         = verde | amarelo | laranja | vermelho | azul (confirmado) | roxo (em_atendimento) | pausado
Default condições   = LX, Miúda, Pirulito, Diversa, Bica Corrida, Granel, Bag, Grauda (batata);
                      Sem acabamento (codigo sem_acabamento), Acabamento em andamento, Pronta para uso (residuo)
Default departamentos (suggested) = Produção, Manutenção, Qualidade, Administrativo, Comercial/Logística
```

---

## 7. Permissions and roles

Roles are dynamic (stored in the DB). The **permission catalog is code** and is served by `GET /api/permissions` as `{ key, group, label }`.

| key | group | meaning |
|---|---|---|
| dashboard.view | Dashboard | See the dashboard |
| lancamentos.view | Lançamentos | See RTs (own / accessible) and the Painel Produção |
| lancamentos.view_all | Lançamentos | See every user's RTs; also grants **all units** |
| lancamentos.create | Lançamentos | Open RT, Iniciar Turno, assume/finish/release plans, open stock counts |
| lancamentos.edit | Lançamentos | Edit an open RT (turno, unit, crew, occurrences) |
| lancamentos.finalize | Lançamentos | Finalize own RT |
| lancamentos.finalize_others | Lançamentos | Finalize another user's RT |
| lancamentos.assign | Lançamentos | Choose the responsible user when opening an RT |
| lancamentos.correct | Lançamentos | Correct a finalized RT (edit RT, crew, productions, add a manual production) |
| lancamentos.delete | Lançamentos | Delete an RT (with justification) |
| turno.obrigatorio | Lançamentos | Must "Iniciar Turno" before any stock move, production or plan assumption (ignored for admins) |
| productions.view | Produção | List all productions |
| productions.create | Produção | Add a production; drafts |
| productions.edit | Produção | Edit own productions (open RT) |
| productions.delete | Produção | Delete own productions (open RT) |
| productions.others | Produção | Edit or delete other operators' productions |
| estoque.view | Estoque | See balances and history |
| estoque.manage | Estoque | Entradas, saídas, transfers |
| estoque.corrigir | Estoque | Correct own manual moves (qty, item, supplier, condition) |
| estoque.corrigir_outros | Estoque | Correct other users' moves |
| estoque.items | Estoque | Edit or delete balance lines (admin card) |
| estoque.conferir | Estoque | Stock count (draft, document) |
| estoque.conferir_ajuste | Estoque | Adjust balance from a count |
| estoque.compra | Estoque | Post an entrada with motivo Compra |
| estoque.config | Estoque | Entrada/Saída field config per stock |
| estoque.resumo | Estoque | Configure the Stock Summary |
| custos.view | Custos | See costs and values |
| custos.config | Custos | Costing config, unloading/commission, buyers, departments, indirects, pricing |
| custos.lancar | Custos | Enter purchase values; fill/correct costs; split freight |
| reports.view | Relatórios | See reports |
| reports.export | Relatórios | Export reports (frontend-only) |
| planning.view | Planejamento | See plans |
| planning.manage | Planejamento | Create/edit plans, adjust target/date, reopen incomplete |
| planning.assume_others | Planejamento | Assume plans in another user's RT |
| planning.link | Planejamento | Link/unlink productions ↔ plans, adjust RT date/time |
| planning.status | Planejamento | Change plan status manually |
| manutencao.view | Manutenção | Maintenance dashboard and tickets |
| manutencao.abrir | Manutenção | Open a ticket; see own tickets |
| manutencao.atender | Manutenção | Confirm/start/pause/finish tickets, set priority, parts consumption |
| manutencao.cadastros | Manutenção | Machines, parts |
| manutencao.agenda | Manutenção | Calendar: create for self or for the Mecânico role, assume, run tasks |
| manutencao.agenda_atribuir | Manutenção | Assign tasks to a specific person; act on others' tasks |
| manutencao.corrigir | Manutenção | Correct tickets (description, cause, service, downtime, final state) and tasks (title, description, time) |
| manutencao.gerenciar | Manutenção | Edit/reopen/cancel-anytime/delete tickets and tasks (incl. parts and deadline) |
| manutencao.config | Manutenção | Causes, deadlines per urgency, alternate responsibles, purchase alert |
| catalog.view | Cadastros | See the catalog (search) |
| catalog.manage | Cadastros | Manage the catalog |
| users.view | Administração | See users |
| users.manage | Administração | Manage users. Non-admins cannot touch admins or change their own role. |
| roles.view | Administração | See roles |
| roles.manage | Administração | Manage roles |
| perfil.ver_como | Administração | "View the system as another role" (never as Administrador) |
| audit.view | Administração | Audit log |
| profile.view | Meu Perfil | Own profile page |
| locked.edit | Administração | Edit locked fields (RT/production responsible user, …) |

### Default roles
- **Administrador** (`is_system=1`): every permission. **On every boot**, any permission missing from the catalog is inserted for system roles.
- **Encarregado** (formerly "Operador"; queries accept both names for shop-floor checks): `lancamentos.view, lancamentos.create, lancamentos.finalize, productions.view, productions.create, planning.view, estoque.view, estoque.manage, profile.view, turno.obrigatorio, manutencao.abrir`. Old migrations also gave it `productions.edit`, `manutencao.corrigir`, `manutencao.view`.
- **Gestor** / **Supervisor**: created **once**, on a fresh install, if neither exists. It gets every permission **except** `roles.manage`, `users.manage` and `GESTOR_FORA` = `lancamentos.finalize_others, lancamentos.assign, lancamentos.correct, productions.others, planning.assume_others, estoque.items, estoque.corrigir_outros`. After that it is never touched by boot.
- **Mecânico**: `manutencao.view, manutencao.abrir, manutencao.atender, manutencao.agenda, estoque.view, profile.view` (+ `manutencao.corrigir`).
- New permissions are **not** auto-distributed to non-admin roles. The admin assigns them in the Perfis screen.

### Role / user management rules
- Role `name` is unique (409). The system role cannot get a restricted permission list (400) and cannot be deleted. A role with users cannot be deleted (409, with the count).
- Users: email unique (409). Only an admin creates, edits or deletes admin users or gives the admin role. A non-admin cannot change their own role.
- The last active admin cannot be deactivated or deleted.
- A user with an open RT cannot be deleted. A user cannot delete themselves. Deletion requires a justification.
- Deletion is soft: `deleted=1, active=0, email='excluido-{id}-{email}'`. The name stays on historical records and the email becomes free again.

---

## 8. Authentication, session and data scope

### Login
`POST /api/auth/login { email, password }` → the user must be `active=1`. bcrypt compare. Returns `{ token, user }`.
JWT payload `{ sub: userId }`, signed with `JWT_SECRET`, expires in `JWT_EXPIRES`.
Header: `Authorization: Bearer <token>`. Every request reloads the user from the DB (permissions take effect immediately).

### Session user object (`req.user`, also returned by `/me`)
```jsonc
{
  "id", "name", "email", "active": true, "role_id", "role_name", "role_is_system",
  "is_admin": bool,                  // role.is_system
  "permissions": string[],
  "allowed_lines": number[],         // not enforced
  "unit_ids": number[], "setor_ids": number[],
  "all_units": bool,                 // is_admin || has lancamentos.view_all || unit_ids empty
  "turno_id", "turno_name", "turno_start", "turno_end",
  "can_locked": bool,                // is_admin || locked.edit
  "ver_como"?: { perfil_id, perfil_nome, perfil_real, nome_real }
}
```

### "Ver como" (impersonate a role)
- Requires `is_admin` or `perfil.ver_como`, and the user must not already be impersonating.
- `POST /api/auth/ver-como/perfil/:id` returns a token `{ sub, perfil }` valid for **1h**. The target role cannot be a system role.
- While active: the same user (units, stocks, RTs) but the role's permissions; `is_admin=false`; `all_units` and `can_locked` are recomputed from the role's permissions; the name becomes `"<Name> (como perfil <Role>)"` in every record and audit row. `PUT /me` is forbidden.
- Start and end are audited (entity `perfil`, action `Ver sistema como perfil`).
- If the token's role disappears or becomes a system role, or the user loses the permission → 401.

### Authorization helpers
- `authorize(key)`: 403 `{ error:'Sem permissão para esta ação.', need: key }`.
- `authorizeAny(...keys)`: passes with any of the keys. The fine-grained rule lives in the handler.
- `can(user,key)` = `is_admin || permissions.includes(key)` (used for RT/production rules).

### Data scope
- **Units:** `all_units` or `unit_id ∈ unit_ids`. Applies to RT lists, dashboards, stock, tickets, plans (plans with `unit_id=null` are visible to everyone; for Início only to `all_units`) and costing.
- **Stocks:** `setorAllowed` = unit allowed AND (`is_admin` OR `setor_ids` empty OR `setor.id ∈ setor_ids`). `GET /estoque/setores?todos=1` returns every stock of the user's units (transfer destinations).
- **RT access (`canAccess`):** `is_admin` OR `lancamentos.view_all` OR responsible user OR current assumer of a plan running in that RT OR has registered a production in that RT. Use a set-based version for lists.

---

## 9. Cross-cutting rules

### 9.1 Audit log
- Write one row per **direct user action** (create, edit, delete, status change, …).
- **Automatic side effects are never audited separately**: stock deductions from productions, empty-box entries, fardo entries on finalize, maintenance parts deduction. They are implied by the user action that caused them.
- `details` is usually a diff, `Label: before → after · …`, listing only changed fields. Empty or null shows as `—`.
- `GET /api/audit`: 15 per page; filters `entity`, `usuario` (= user_name), `q` (ILIKE over code + details + justification + action + user, with escaped `%_\`); sort `ordem ∈ {created_at(=id), entity, action, entity_code, details, justification, user_name}` `dir asc|desc` (default id desc, NULLS LAST). Returns `{ audit, total, page, pages, entities[], usuarios[] }`.

### 9.2 Turno obrigatório (start-of-shift gate)
- Users with `turno.obrigatorio` who are not admins can only run stock moves, add/edit/delete productions or assume plans **while they are responsible for an open RT**.
- Middleware response: 409 `{ error: MSG_TURNO, turno_obrigatorio: true, need_rt: true }`. MSG_TURNO = "Inicie o seu turno antes de movimentar: Painel Produção › Iniciar Turno (identificação e conferência dos estoques)."
- These users **cannot** use `POST /lancamentos` (403). They must use Iniciar Turno.
- Applied to: `POST/PUT/DELETE productions`, `POST /planejamento/:id/assumir`, every `POST /estoque/*` move, transfer, correct, trocar-item, fornecedor, card edit/delete.

### 9.3 Concurrency
- `trava(key)` = `pg_advisory_xact_lock(hashtext(key))` inside a transaction.
  - `rt:{opId}` on RT finalize (prevents a double finalize and duplicated fardo entries).
  - `saldo:{setorId}:{item_kind}:{item_id}` on saídas, transfers and corrections. **Re-check the balance after taking the lock.**
- Tickets: state transitions use `UPDATE … WHERE id=? AND status=<expected>` and re-read. On mismatch → 409 "Outro usuário alterou este chamado agora. Atualize a tela."
- Plan delete: `SELECT … FOR UPDATE` and re-check inside the transaction.
- Plan assume: re-check inside the transaction.
- Task assume: `UPDATE … WHERE responsavel_id IS NULL`, then re-read.
- Stock count lock: see §10.5.
- A thrown `Recusa(status, body)` inside a transaction rolls back and the route answers with that status and body.

### 9.4 Transactions
Wrap every multi-row write in one transaction: RT creation + code, Iniciar Turno (RT + counts), production write + stock, finalize, deletes, transfers, ticket finish + parts, etc.

---

## 10. Domain rules by module

### 10.1 RT (Relatório de Turno) lifecycle

**Opening (`POST /lancamentos`, not for `turno.obrigatorio` users) and Iniciar Turno.** Shared checks (`checaNovoRT`):
1. `unit_id` must be allowed for the user.
2. The responsible user defaults to the caller. Picking another user requires `lancamentos.assign`; the target must be an active Encarregado/Operador.
3. **One open RT per responsible user.** 409 with `open_op_id` (when it is the caller's own).
4. Create: `code` = next RT code for today, `op_date` = today, `start_time` = now HH:MM, `shift` = turno name, status `andamento`.

**Iniciar Turno** (two steps):
- `POST /lancamentos/iniciar-turno/preparar { turno_id, unit_id }` (both required) → validates and returns the stocks to count: the unit's first active `producao` stock (`tipo:'insumos'`) and the stock that receives fardos (`tipo:'fardos'`), when they register moves.
- The frontend runs the stock-count flow (§10.5) for each stock.
- `POST /lancamentos/iniciar-turno { turno_id, unit_id, conferencias:[{ setor_id, linhas, obs }] }` → for each required stock: the count must still be open (and not locked by someone else); new items must be adjusted; **every balance line with saldo>0 must be counted**. Then, in one transaction: create the RT, write `stock_line_checks`, delete the count, and insert `op_conferencias` with the line snapshot `{…key, name, line, grupo, unit, marca_name, fornecedor, condicao, sistema, contado, diferenca, ajuste, novo}`.

**Editing (`PUT /lancamentos/:id`, `lancamentos.edit` or `lancamentos.correct`):**
- A finalized RT is locked unless the user has `lancamentos.correct`. An open RT requires `lancamentos.edit`.
- `equipe`/`ocorrencias`/`cavaco` are validated like finalize (`parseTurno`).
- `responsible_user_id` change requires `can_locked`; the target must be active; on an open RT the target must not already have another open RT.
- `turno_id` (updates `shift`) and `unit_id`.
- Audit action: "Edição do RT" or "Correção do RT concluído".

**parseTurno (crew + occurrences + cavaco):**
- `equipe.escalados` and `equipe.presentes` are required. Faltas, atrasos and motivo are optional. All numbers must be non-negative integers.
- `ocorrencias` ⊂ OCORRENCIAS_RT. "Sem ocorrências" is exclusive. "Outro" requires `ocorrencia_outro`.
- `cavaco { insumo_id (must be classificacao cavaco), fornecedor_id, qualidade ∈ QUALIDADES or '', obs }`.

**Finalize (`POST /lancamentos/:id/finalize`, `lancamentos.finalize`):**
- Only the responsible user, or someone with `finalize_others`. The body is the crew/occurrences/cavaco (required).
- In one transaction, under `trava('rt:id')`, and re-checking the status:
  1. save the crew/occurrences/cavaco;
  2. every plan still running in this RT → `endExecution(plan, incompleto=true)`;
  3. `status='concluida'`, `end_time` = now, `end_date` = today;
  4. `applyProducedEntry(op)` → fardo entry for every production without one.

**Date/time adjustment (`POST /lancamentos/:id/horario`, `planning.link`):**
- Start date and time are required, `HH:MM`, not in the future.
- On a finalized RT the end date and time are also required: end > start, at most 24h, not in the future.
- On an open RT an end value is rejected.
- `op_date` becomes the start date; the code does not change.

**Delete (`DELETE /lancamentos/:id`, `lancamentos.delete`, justification required):**
- Audit first.
- Remove the RT's automatic stock moves (`baixa_producao`, `gordura_vazia`, `entrada_producao`), consumptions, materia_prima, productions and drafts.
- Plans pointing at this RT: `op_id` = the last RT that has a production of that plan (or null), `assumed_by=null`, `status='planejado'`.

**RT detail payload (`lpDetail`):**
- The `ops` row with code rewritten, plus `unit_name`, `turno_name`, `responsible_name`, `cav_name`, `cav_fornecedor_name`.
- `plans[]`: plans running here, or with productions here. Each one is `planOut` + `running_here`, `produced_here_bags`, `produced_here_kg`. `plan` = the one running here.
- `productions[]` (see productionOut below), `totals { kg, bags, loss, count }`, `duration` ("HHhMMmin"), `conferencias[]` (with `itens`, `conferem`, `com_diferenca`, `ajustadas`).

**Duration rule:** the time during which **at least one** production was running. Overlaps count once; gaps do not count; midnight crossing is handled; productions without an end are ignored. Each production is positioned relative to the RT start (or the first production); a production starting up to 4h before the base counts as before. Capped at 24h.

**productionOut:**
- The row plus `line_name`, `product_name`, `turno_name`.
- `consumo[]` (insumo, qty, marca, forn_id, fornecedor_name, `is_gordura`, `kg = qty × peso`).
- `materias_primas[]` (+ `materia_prima` = the first, kept for compatibility) with variety name, condition, supplier, `peso_saco`, `kg`, `unit`.
- `ocorrencias_list`, `rend_batata` = kg ÷ Σsacks, `rend_gordura` = kg of fat ÷ kg, `kg_gordura`, `tempo` (end−start, +24h if negative), `plan_code`, `plan_date`.

### 10.2 Productions

**Create (`POST /lancamentos/:opId/productions`, `productions.create` or `lancamentos.correct`; turno gate):**
- RT access is required. A finalized RT requires `lancamentos.correct`; an open RT requires `productions.create`.
- **Product/line resolution:**
  - With `planejamento_id`: the plan must be running in **this** RT (`assumed_by` set and `op_id = this RT`); product and line come from the plan.
  - Without: the product must have a line; the line = the product's line.
- Validation: product and line required; times are `HH:MM`; end ≠ start; every potato line with qty>0 has a quality; "Outro" requires text.
- `writeProduction` (transaction):
  - `kg = bags × peso_fardo`. Responsible user = caller, or `b.responsible_user_id` when `can_locked`. `turno_id` = the responsible user's turno.
  - Insert the production (start defaults to now).
  - For each `consumo {insumo_id, qty, marca, forn_id}` with qty: insert a consumption. If the insumo is gordura, resolve `residuo_id` (below).
  - For each `materias_primas {insumo_id, fornecedor_id, data_entrada, qualidade, obs, qtd_sacos, condicao_id}` with qty>0: insert, and add to the stock deduction (no brand; condition only).
  - `applyProductionStock(op, prodId, op.op_date, user, items)`:
    - each item → `saida`, `baixa_producao`, from the unit's first active `producao` stock, on the normalised balance line. **The balance may go negative**; return warnings "`<item> (<attrs>): saldo X <unit>`".
    - gordura items with a residuo → `entrada`, `gordura_vazia`, in the empty-box stock with condition `sem_acabamento`, same qty.
  - If the RT is already finalized, apply the fardo entry for this production immediately.
- Afterwards, `autoFinishIfMeta(planId)`: if the plan is running and produced ≥ target → `endExecution` + audit "Produção concluída". The response includes `plan_finalizada`.
- Response: `{ lancamento, stock_warnings, plan_finalizada }`.

**Residuo for a gordura brand:** among active resíduos, the one whose `marcas` contains the brand (case-insensitive); else the one with `outras_marcas`; else the legacy `insumo_gordura_id` match.

**Empty-box stock:** the unit's `residuos` stock with `registra≠0`, ordered by `recebe_caixas DESC, id`.
**Fardo stock:** the unit's active `processo` stock, ordered by `recebe_producao DESC, id`.

**Edit (`PUT /productions/:id`):**
- On an open RT: `productions.edit`, and own production unless `productions.others`. A finalized RT requires `correct`.
- The plan link is preserved.
- Rewrite: delete consumptions, MP rows and the production's automatic stock moves; remember whether a fardo entry existed (if yes, redo it after the rewrite).
- Crew/occurrences on the production are preserved when not sent (legacy).

**Delete (`DELETE /productions/:id`):** same permissions with `productions.delete`. Reverse the stock moves and the fardo entry, then delete the children and the row.

**Drafts:** `GET/PUT/DELETE /lancamentos/:opId/draft`, keyed by user + RT; the JSON payload is opaque to the server. Upsert.

### 10.3 Planning

**Computed status (`statusOf`), checked in this order:**
1. stored `concluido`, or produced_bags + ε ≥ bags_meta → `concluido`
2. stored `incompleto` → `incompleto`
3. `assumed_by` set → `producao` if it has productions in the current RT (`op_id`), else `assumido`
4. produced_bags > 0 → `parcial`
5. otherwise `planejado`

`produced` = SUM of bags and kg, COUNT of productions with `planejamento_id = plan`, **in any RT**.
`meta_result` (only when concluido): `sobra` if produced > target, `atingida` if equal, `nao_atingida` otherwise.
`assumable` = status ∈ {planejado, parcial}.

**planOut** returns the row + status, `variedade_id`/`insumo_id`, names (line, product, variety, unit, assumed_by, assumed turno), `op_code`, `op_status`, `exec_op_id`, `produced_bags`, `produced_kg`, `produced_count`, `remaining_bags`, `meta_result`, `assumable`, `pct`.

**Visibility:** `unit_id` null, or `all_units`, or `unit_id ∈ unit_ids`.

**Rules:**
- **Create:** `plan_date` and `product_id` required; the product must have a line; `bags_meta > 0`; `kg_meta` computed; code generated inside the transaction; status `planejado`.
- **Full edit** (`PUT /:id`): only when never assumed (`op_id` null). Line re-derived from the product.
- **Adjust target** (`PUT /:id/meta`): only when status `parcial`; new target > 0 and ≥ produced.
- **Change date** (`PUT /:id/data`): YYYY-MM-DD, different from the current date, not running, **justification required**.
- **Reopen** (`POST /:id/reabrir`): only stored `incompleto` → `planejado` (it shows as Parcial if it has production).
- **Manual status** (`POST /:id/status`, `planning.status`): target ∈ `disponivel`(→`planejado`) | `incompleto` | `concluido`; not while running; `concluido` only when the target is reached; others only when not reached. Optional justification.
- **Delete:** blocked if running or if it has any production (re-checked under a row lock).
- **Assume** (`POST /:id/assumir`, `lancamentos.create`, turno gate):
  - `body.op_id` names an RT: it must be open, and owned by the caller unless they have `planning.assume_others`.
  - Without `op_id`: the caller's open RT. None → 409 `need_rt`; more than one → 409 `need_choice` + `ops[]`.
  - Inside the transaction: the plan must be visible, not already assumed, not concluido or incompleto; the plan unit must match the RT unit (when set); **the RT's responsible user may have only one running plan**.
  - Sets `op_id`, `assumed_by` = RT responsible user, `assumed_turno_id` = RT turno or the user's turno. Returns 201 `{ op_id }`.
- **Finish / Release** (`POST /:id/finalizar` / `liberar`): the plan must be running; the caller must be a manager (`planning.manage`/admin), the assumer, or the RT responsible user. `endExecution(plan, incompleto = finalizar)`.
- **endExecution:**
  1. fardo entry for this plan's productions in its RT;
  2. clear `assumed_by` and `assumed_turno_id`;
  3. if `incompleto` and the target was not reached → stored status `incompleto`;
  4. returns `{ produced, reached, remaining }`.
  Release does not mark it incompleto, so the rest goes back to the pool as Parcial.
- **Traceability** (`GET /:id/rts`): every RT with productions of this plan, plus the RT currently executing it. Per RT: code, dates and times, status, responsible user, `pode_abrir`, `em_execucao`, warnings (different date / different unit), totals and productions.
- **Production day rule (dashboards and reports):** a production linked to a plan counts on **plan_date**; a manual production counts on the RT's `op_date`. SQL: `COALESCE(pl.plan_date, o.op_date)`.

**Linking productions to plans (`planning.link`):**
- `GET /lancamentos/:id/vinculo`: `producoes` = unlinked productions, each with candidate plans; `vinculadas` = linked ones, with the current plan and alternatives.
- Candidate plan: same product; same unit as the RT (or no unit); computed status ∈ {planejado, parcial, incompleto, assumido, producao}.
- `POST /lancamentos/:id/vincular { production_id, planejamento_id }`: only a manual production; same product; must be a candidate. Sets `planejamento_id`; sets the plan's `op_id` if it is null. Then `autoFinishIfMeta`.
- `POST /lancamentos/:id/vinculo/trocar { production_id, planejamento_id|null, justification? }`: the old plan must not be running. Switch or unlink. The **old plan becomes `incompleto` if it falls below target**. Then `autoFinishIfMeta` on the new plan.

### 10.4 Stock ledger

**Balance line key** (`normKey`), keeping only the attributes valid for the item:
- `produto`: `line_id` = the product's line.
- `insumo` componente (classificacao ≠ materia_prima): `marca` + `forn_id`.
- `insumo` materia_prima (batata): `condicao_id`.
- Any item: `condicao_id` is kept only when the condition's `tipos` includes the item type (batata always allowed).
- `residuo`: `tamanho` ∈ G/M/P.
- Item type for conditions: insumo MP → `batata`, other insumo → `componente`, produto → `fardo`, residuo → `residuo`, peca → `peca`.
- Key equality treats null, 0 and '' as equal (COALESCE on each part).

**Balance** = Σ entrada − Σ saida filtered by the key, unit and setor.

**Visibility:** a balance line is hidden when its item, supplier or condition is inactive.

**Stock allowed kinds:** see ALLOWED_KINDS. Moving resíduos between stocks is only allowed when both are `residuos` stocks.

**Locked stocks** (`registra=0`): no balance or moves, and not listed for the user. They can be a transfer destination: only the saída leg is written.

**Manual entrada/saída (`POST /estoque/move`)**, evaluated in this order:
1. The stock is allowed, registers moves, is not locked by someone else's count, and accepts the item kind.
2. `produto` must have a line.
3. Apply the stock's field config (`setor.config.entrada|saida`): see setorConfig below. Fields: `data`, `tipo` (manual/outro), `motivo`, `item_forn` (supplier+brand of components; entrada only), `condicao` (batata; entrada only), `ponta` (origin/destination). Modes: `obrig` | `opc` | `oculto`.
4. Normalise the key; validate the supplier and condition exist; a condition sent but not valid for the item → 400.
5. A resíduo entrada requires a condition if any active `residuo` condition exists.
6. qty > 0.
7. Motivo: required if `obrig`; `outro` requires text (stored as "Outro: …").
8. Date defaults to today (required if `obrig`).
9. Origin/destination: required if `obrig`; must be in `pontas`; `unidade` must be released (not the stock's own unit; the list may be empty = all); `setor` must be released; `venda` requires text.
10. Any supplier involved (the item's supplier or the origin/destination supplier) must pass `fornecedorNoEstoque`.
11. **Compra** (entrada, motivo `compra`):
    - requires `estoque.compra`;
    - components with the `item_forn` field visible must have the item's supplier, and the origin becomes that supplier;
    - a supplier is required one way or the other;
    - `doc_num` is required;
    - with `custos.lancar`: `valor_unit > 0` is required and `frete` is optional (stored as 0 when a value is given); without it the values stay null and show up as pending;
    - unloading and commission come from `est_descarga` (§10.7).
12. Saída: qty ≤ balance (checked before and after `travaSaldo`). Otherwise 400 "Quantidade solicitada (…) superior ao saldo disponível (…)".
13. Insert and audit ("Entrada manual" / "Saída manual"). Response: `{ move (values stripped without custos.view), saldo }`.

**Transfer (`POST /estoque/transfer`):**
- Different stocks. Origin allowed; destination unit allowed. Origin registers moves. Neither stock is locked by a count. The destination is released for the origin. Both accept the item (the destination only when it registers moves).
- Available = balance + (for products in the fardo-receiving stock) **fardos pending in open RTs of that unit that have no entry yet**. This is the "early withdrawal": the RT finalize covers the negative balance.
- Saída leg (`transferencia`, dest=setor) with `transfer_id` = its own id. Then, if the destination registers moves, the entrada leg (orig=setor, same `transfer_id`). The balance line attributes travel with it.
- Response: `{ transfer_id, move_id, saldo_origem, saldo_destino }`.

**Correct qty (`POST /estoque/correct`, `estoque.corrigir` or `estoque.items`):**
- The caller may correct only their own moves unless admin or `estoque.corrigir_outros`.
- Not on a correction row. `motivo` required. `qty_correta` ≥ 0.
- effective = orig.qty ± existing corrections. dif = correct − effective (0 → 400).
- Write a `correcao` row (`correcao_de=orig`) with kind = orig.kind if dif>0, the opposite kind if dif<0.
- If it becomes a saída and the balance would go negative without `confirmar:true` → 409 `precisa_confirmar`.
- Runs under `travaSaldo`.

**Change item (`POST /estoque/move/:id/trocar-item`):**
- Only `manual`/`outro` moves; own-move rule; motivo required; `target = "kind:id[:line]"` must be among the stock's movable items; tamanho is kept.
- Moves the original and its corrections to the new key.
- Negative balance check (with `confirmar`).
- If it is a Compra and the item changed → clear the values (back to pending). If only the supplier changed and the origin is a supplier → set the origin supplier.

**Change supplier (`POST /estoque/move/:id/fornecedor`):** only for moves whose origin (entrada) or destination (saída) is a supplier and that have no item supplier (`forn_id`). Updates `orig_forn_id`/`dest_forn_id` only.

**Admin balance-line card (`estoque.items`, justification required):**
- `POST /estoque/card/edit { mode:'item', target, novo_marca?, novo_forn_id?, novo_condicao_id? }` → move **every** move of that line in that stock to another key.
- `{ mode:'saldo', novo_saldo ≥ 0 }` → an `ajuste` move with the difference.
- `POST /estoque/card/delete` → delete every move of the line in that stock.

**Inform cost (`PUT /estoque/moves/:id/custo`, `custos.lancar`):** only `manual`/`outro` **entradas**. Sets `motivo_tipo='compra'`, `motivo='Compra'`, `valor_unit` (>0, required), `frete`, `doc_num` (required) and the unloading/commission extras (keeping the frozen values). Audited before → after.

**Comprovante (`GET /estoque/comprovante/:id`):** only `manual`/`outro`/`transferencia`. A transfer shows the saída as the document and the entrada as the destination. **No money values or buyer** (it is shared); `doc_num` is included.

**Moves list (`GET /estoque/moves?setor_id&<key>`):** every move of a line (desc), with `op_code`, `responsavel` (the production's responsible user, else the RT's), `tipo_label`, `origem`/`destino` labels, `pode_corrigir`, and values only with `custos.view`. It also returns `ver_custos` and `lancar_custos`.

**Balances (`GET /estoque/saldos?setor_id`):**
- Every visible line with name, unit, product line, grupo (`batata|componente|produto|residuo|peca`), brand/supplier/condition/size labels, categoria, saldo, `ultima` (last move created_at), `conf` (last count), `pendente` (fardos in open RTs).
- Plus the setor, `pendentes[]`, `bloqueio_turno` (message or null) and the `conferencia` state (`rascunho`, `aberta_por` when someone else holds the lock).
- Maintenance stocks: each part gets `minimo` and `abaixo_minimo`; parts with a minimum and no moves appear with saldo 0.

**History (`GET /estoque/historico`):** last 500 moves across all stocks, labelled. Note: not unit-scoped today; v2 should scope it.

**setorConfig (JSON in `setores.config`), normalised:**
```jsonc
{
  "fornecedores": number[],          // released supplier ids (empty = all of the type's segments)
  "fornecedor_segmentos": string[],  // legacy, used only while fornecedores is empty and tipo≠processo
  "entrada": { "data","tipo","motivo","item_forn","condicao","ponta": "obrig|opc|oculto", "pontas": string[], "unidades": number[] },
  "saida":   { "data","tipo","motivo","ponta": "...", "pontas": string[], "unidades": number[], "setores": number[] }
}
```
- Defaults. Entrada: data, tipo, motivo and ponta `obrig`; item_forn and condicao `opc`; pontas = all PONTAS_ENTRADA. Saída: data, tipo, motivo and ponta `obrig`; pontas = setor, unidade, fornecedor, outro (no `venda`).
- Empty `pontas` falls back to the default.
- **Resíduo stocks: `fornecedor` is removed from pontas** (empty → `['outro']`).

**fornecedorNoEstoque(setor, fornecedor):**
- A supplier without segments → error.
- A resíduo stock → error ("não usa fornecedor").
- If `fornecedores[]` is set → the supplier must be in it.
- Else, if the legacy segments are set and tipo ≠ processo → a segment must match AND belong to the type.
- Else → a segment must belong to the type.
- Segment-to-type mapping: processo ⇢ `Granel`; manutencao ⇢ `Peças`; residuos ⇢ none; producao ⇢ anything except Granel and Peças.

### 10.5 Stock count (conferência)
- One open count per stock (`stock_conferencias`). Opening (`estoque.conferir` or `lancamentos.create`) creates it or takes the lock: `lock_until = now + 2min`, renewed by `ping` every ~30s.
- **While someone else holds an active lock**, manual moves on that stock are blocked: 409 "O estoque X está em conferência por Y…". Automatic RT moves are not blocked.
- `liberar` releases the lock: a count never saved as a draft is deleted; a draft keeps its data with no lock.
- `rascunho` saves the lines and obs, sets `rascunho=1` and releases the lock. `descartar` deletes the count.
- Lines: `{ <key>, contado (≥0|null), confere, base (system balance when counted), ajuste, novo }`, at most 3000.
- `ajustar` (`estoque.conferir_ajuste`): for each counted line, `dif = contado − current balance`; one `conferencia` move per non-zero difference. New items must be accepted by the stock and have a valid supplier. When `todas` is sent, the full count is saved as a draft with the adjustments marked.
- `finalizar` (`estoque.conferir`): at least one counted line; new items must be adjusted. Upsert `stock_line_checks` (replace per key), delete the count, audit, and return the document payload `{ estoque, unidade, iniciada_por/em, finalizada_por/em, obs, linhas[] }`. The document is rendered on the frontend.
- Iniciar Turno reuses this flow but requires every positive-balance line to be counted and saves the result in `op_conferencias` (§10.1).

### 10.6 Stock summary (Resumo do estoque)
- Configured per unit in `units.resumo_estoque` (JSON array). null → default.
- Indicator: `{ nome ≤60, bloco ≤40 ('Geral'), tipo: batata|gordura|fardos|residuos|pecas|itens, itens: ['insumo:ID'|'produto:ID'|'residuo:ID'], setores: number[] (empty = all accessible), separar: total|linha|item, total: bool, kg: bool (default true) }`.
- Default: Sacos de Batata (Insumos, batata, kg), Gordura (Insumos, gordura, kg), Fardos (Fardos produzidos, separar=linha, total, kg), Resíduos (separar=item, no kg). "Peças da manutenção" is added automatically when no `pecas` indicator exists.
- Stock types per indicator: batata and gordura → producao; fardos → processo; residuos → residuos; pecas → manutencao; itens → any. An indicator is skipped if the user has no stock of that type.
- Sums **only positive balances**. kg = saldo × insumo peso or product peso_fardo (resíduos have no weight).
- Grouping: separar `total` → one row; `linha` → by product line; `item` → by item name. "Total de X" row when `total` is set and there is more than one group.
- Parts indicator: adds an "Abaixo do mínimo" row with the count.
- Response: `{ blocos:[{ titulo, linhas:[{ nome, qty, kg, units[], icon, cls, vazio?, total? }] }], estoques, pode_configurar }`. Icon map: batata leaf/ic-amber, gordura weight/ic-red, fardos bag/ic-green, residuos loss/ic-grey, itens box/ic-grey, pecas tool/ic-grey.

### 10.7 Costing (Custeio)

**Purchases** = stock_moves with `kind='entrada' AND motivo_tipo='compra' AND valor_unit IS NOT NULL AND tipo IN ('manual','outro')`.
**Effective qty** = qty + Σ corrections pointing at it (same kind adds, opposite kind subtracts).
**Unit cost of a purchase** = `(qty_ef × (valor_unit + descarga_unit + comissao_unit) + frete) / qty_ef`.

**Method `semanal` (default):**
- Per item (all units, brands and suppliers together), per week (Sunday start): `Σ(qty_ef × (valor+descarga+comissão) + frete) / Σ qty_ef`.
- The price for a day = that day's week, else the last earlier week with purchases. That week is the "origem do preço".
- An item never purchased → no cost (null).

**Method `medio` (moving average):**
- Walk every insumo move ordered by (move_date, id); skip corrections of purchases (already inside qty_ef).
- On a purchase: `avg = (max(q,0)·avg + q·unit) / (max(q,0)+q)`. If there is no average yet or q≤0, avg = unit.
- Every other move only changes q.
- Snapshot the average per date. The price for a day = the last snapshot ≤ that day. Stock that existed before the first purchase has no cost.

**Production cost (`custoProducoes`):**
- For each production: items = its `baixa_producao` moves, priced at the **production day** (plan_date or op_date). An item with no price adds `qty_sem_custo` and increments `sem_custo`.
- **Fat sharing per RT:** sum every fat item (qty, R$) across all productions of the RT, then split by kg among productions whose product has a fat component (`product_components` → insumo `uso_rendimento='gordura'`) AND kg > 0.
  - Items are flagged `rateio_gordura`, with `qty_lancada` (what was actually entered in that production).
  - Productions outside the split get `gordura_repassada` (qty entered there that was moved to the others).
  - If no production qualifies, keep what was entered.
  - Stock deductions and yields are **not** affected.

**Indirect costs (`indiretosProducoes`):**
- If `indiretos=0` → 0.
- Per production: month = production day `YYYY-MM`. For each indirect cost of the same unit and month (department with a line → only productions of that line): `valor × base(prod) / base(month, unit, line?)`, where base = kg (or bags when `rateio='fardos'`) of every production of that month/unit(/line).
- The current month uses what has been produced so far.

**Pricing (`GET /custos/preco`):**
- Period = the last `semanas` weeks up to today.
- Per product: sum fardos, kg, inputs and indirects, **excluding productions with any costless item or with no consumption recorded** (counted in `fardos_fora`).
- `custo_fardo = (insumos + indiretos) / fardos`.
- `sugerido = custo / (1 − (impostos + despesas + margem)/100)` (only when the sum is < 100%).
- `margem_real = (1 − (impostos + despesas)/100 − custo/preco_atual) × 100`.
- Also aggregated per line.

**Variation alert:** for a purchase, `custo_compra` vs the cost of the previous week. `var_pct`. `alerta = alerta_pct > 0 AND |var| ≥ alerta_pct`.

**Pending items (`/custos/pendencias`):**
1. purchases without a value;
2. "entradas sem custo" = insumo entradas with `motivo_tipo IS NULL`, `tipo IN (manual, outro)`, not a correction, not a transfer, since `desde` (default: start of the week `semanas−1` weeks ago), qty_ef > 0;
3. items consumed in RTs since `desde` with no cost.
The badge count = the sum of the three.

**Freight split (`POST /custos/frete-documento { move_ids[], total, base: valor|qtd }`):** only purchases, units allowed. `valor` base requires every line to have a value. Split by cents proportionally; the last line gets the rounding remainder.

**Unloading/commission per purchase (`extraCompra`):**
- Look up `est_descarga(unit, insumo)`. If absent → no extras.
- If `valor` is set → `descarga_unit` = config value (or the value frozen on the move, when editing), overridable by `custos.lancar`.
- If `comissao=1` → `comprador_id` is required and must be an active buyer (the current inactive buyer is allowed when editing). `comissao_unit` = the buyer's default (or the frozen value), overridable by `custos.lancar`.
- Values are frozen on the move: changing the config later does not change old purchases.

**Config validation:**
- `/estoque/config/descarga` replaces the unit's whole list; each item needs a descarga value (≥0) or comissão.
- Buyers: active users, unique, comissão ≥ 0.
- Departments: unique name ≤80, optional valid line.
- Indirects: unit allowed, active department, `YYYY-MM`, valor > 0, descrição ≤200 required.
- Line pricing: each % in 0–99 and the sum < 100.
- Product price: ≥ 0 or empty.

### 10.8 Dashboards and reports

**Shared "accessible production rows"** (`accessibleProdRows(user, opId?)`): one row per production in an accessible RT:
`{ op_id, prod_id, op_code, op_date (production day), rt_date, status, shift, unit_id, line_id, line_name|'—', resp_id, resp_name, product_name|'—', kg, bags, perda, start_time }`.

**Yield rule (used everywhere):**
- Batata = Σkg of productions that have potato ÷ Σsacks.
- Gordura = Σ(fat qty × insumo peso) ÷ Σkg of productions that have fat.
- Always a ratio of sums, never an average of averages.

**`GET /dashboard`** (`dashboard.view`):
- Period: `date`, or `from`+`to`, else the current week.
- Filters `line_id`, `operator`.
- Returns: indicators (kg, bags, open RTs, losses, productions, rend_batata, rend_gordura, sacos, kg_gordura, `rend_linhas[]`), `by_line`, `by_operator` (only Encarregado/Operador users), `evolution` (per day, ≤120), `previous` (the same-length period before), filter lists, and `today_rows` (open productions in the range).

**`GET /inicio`** (any authenticated user), units-scoped:
- today and yesterday kg/bags;
- today's plan target kg;
- yield today vs yesterday;
- per unit: today's kg and bags plus Sunday–Saturday bars (`futuro` flag);
- `abertos` (accessible open RTs, own first, with turno, unit, production count and kg);
- `planos_hoje`;
- `conferencias` (draft stock counts).

**`GET /painel`** (`lancamentos.view`), the Painel Produção:
- `producao_dia` by product+line with today's plan target;
- `rts_hoje` (today's RTs and open RTs);
- `planos_hoje` (assumable);
- `minha_semana` (own productions this week);
- `rend_ultimo` (yield of the user's last RT with productions);
- `resumo7` (last 7 days: finalized RTs, fardos and kg per line, plans with target reached / total);
- `turno { obrigatorio, rt }`.

**Prefs:** `GET/PUT /painel/prefs` stores `{ cards: string[≤20] }` under the key `painel`. `GET/PUT /dashboard/prefs` stores the rest of the config and keeps `painel`.

**`GET /reports/:type`** (`reports.view`):
- Period default: the last 30 days up to `to`.
- Response: `{ type, title, range, columns[{k,label,num?,oculta?}], rows, totals, summary?, filters{lines} }`.
- Production columns available: sacos, bags, kg, media_batata, cx_gordura, kg_gordura, media_gordura, rts (finalized RTs). New columns come with `oculta:true`.
- Types:
  - `dia`: per day. RTs counted on the day of their **end_date**; days with only finalized RTs are added (`_so:'rts'`). Weekday name appended. Has a summary.
  - `produto_linha`: optional `line_id` filter.
  - `operador_turno`.
  - `perdas`: one row per production with loss > 0.
  - `consumo`: components qty and kg.

**`GET /estoque/report`** (`reports.view`):
- Per stock + balance line: opening balance (before `from`), entradas, saídas, closing balance, number of moves.
- Date = `move_date` or `created_at::date`.
- Filters: unit, setor, categoria, item (`kind:id[:line]`), line.
- Lines with no moves and a zero closing balance are skipped.
- Summary: items, stocks, moves in the period, negative items.

**`GET /custos/relatorio`** (`custos.view`):
- Period default: the current week.
- `visao`:
  - `produto` (default): by product/line/unit;
  - `item`: by consumed item with % of cost and borrowed-week origin;
  - `rt`;
  - `compras`: the period's purchases with freight, unloading, commission, total and unit cost;
  - `batata`: potato per line — sacks, sack cost, sacks/fardo, kg/sack, potato R$/fardo and /kg, plus a Geral row;
  - `insumos`: current cost vs previous week, variation, last purchase, qty and value bought in the period.
- Same response format plus `aviso` (costless items) and `filters.visoes`.

**`GET /custos/rt/:opId`:** per production (inputs, indirects, total, per fardo, per kg, items, fat sharing info) and RT totals.
**`GET /custos/diretos`:** the last 8 accessible RTs with cost; each active insumo's current cost vs the previous week, with the last purchase; pending purchase count; config.

### 10.9 Maintenance

**Ticket lifecycle:**
```text
aberto ──confirmar──▶ confirmado ──iniciar──▶ em_atendimento ──finalizar──▶ finalizado
  │  └──────────────iniciar (also confirms)─────▲      │  ▲
  │                                                    pausar  retomar
  │                                                    ▼  │
  │                                                  pausado
  └─cancelar (opener or mechanic, from aberto|confirmado) ─▶ cancelado
gerenciar: cancel from em_atendimento|pausado|finalizado (parts returned), reopen finalizado|cancelado, delete
```
- **Open** (`manutencao.abrir`):
  - active machine in an allowed unit; `situacao` required; `descricao` required.
  - `parada` → urgency `critica` and `parou_as` HH:MM required (if later than now, it means yesterday). This sets `parada_inicio`.
  - Otherwise `urgencia` is required.
  - `prazo_dias` = the configured default for the urgency.
  - Optional component (must be linked to the machine).
  - Event "Aberto — máquina PARADA desde HH:MM (N min antes do chamado)". A stopped machine → machine `situacao='parada'`, `parada_desde` (kept if already set).
- **Confirm** (`atender`): sets confirmado_* and `mecanico_id`. Optional `urgencia` revision (event) and optional `prazo_dias` (when the urgency changes and no deadline is given → the new urgency's default).
- **Start** (`atender`): from aberto (also confirms) or confirmado. **One active job per person:** the mechanic must not already have another `em_atendimento` ticket or an `andamento` task.
- **Priority** (`/urgencia`): on any active ticket.
- **Pause** (`atender`): from em_atendimento; motivo ∈ MOTIVOS_PAUSA (`outro` requires obs). Sets `pausado_em` and opens a `maq_pausas` row.
- **Resume** (`atender`): one-active-job rule; `pausa_min += minutes since pausado_em`; `mecanico_id` = the person resuming; closes the pause (`retomado_por_nome`).
- **Finish** (`atender`):
  - must be em_atendimento;
  - `causa_id` or `causa_outro` required; `servico` required; `situacao_final` required;
  - `parada_min` ≥ 0, required if the machine was stopped;
  - parts `[{ peca_id, setor_id, qty }]`: lines with the same part+stock are merged; the part must be active; the stock must be `manutencao`, register moves, belong to the ticket's unit and not be locked by a count.
  - In one transaction: status update; a stock **saída `baixa_manutencao`** per part (dest outro text "Chamado CH-… · Máquina") and a `maq_chamado_pecas` row; machine situação update; event.
  - Negative balance is allowed and returned as `avisos`.
- **Machine situação:** back to `funcionando` only when no other active ticket has the machine stopped. `POST /manutencao/maquinas/:id/funcionando` (`atender`) forces it, unless an active stopped ticket exists.
- **Cancel:**
  - Normal: the opener or someone with `atender`, from aberto/confirmado, motivo required.
  - `gerenciar`: from em_atendimento/pausado/finalizado; closes the open pause; **returns the parts** (`estorno_manutencao` entradas; `maq_chamado_pecas` deleted).
  - Either way, a stopped machine is released.
- **Correct/Edit** (`PUT /manutencao/chamados/:id`, `corrigir` or `gerenciar`):
  - descrição;
  - on a finalized ticket: cause, service, downtime, final situação (record only), obs;
  - `gerenciar` only: prazo, and parts on a finalized ticket (reverse the old parts, deduct the new ones);
  - a cancelled ticket can only be edited by `gerenciar`.
- **Reopen** (`gerenciar`, motivo): finalizado/cancelado → `pausado` if it was started (the time since finish counts as pause; a pause row "Reaberto" is opened), else `confirmado`/`aberto`. Parts are returned.
- **Delete** (`gerenciar`, justification): return the parts, delete events, pauses and the ticket; release the machine if it was active and stopped.

**Computed fields (`chamadoJson`):**
- names: maquina_name "Name (codigo)", unit_name, setor_name, componente_name, causa_name ("Outro: …"), status_label, urgencia_label;
- `tempo_espera_min` = aberto → confirmado;
- `tempo_atendimento_min` = worked time start → finish minus pauses;
- `tempo_pausado_min`;
- `vence_em` / `atraso_dias` (from the opening date + prazo, only while active);
- `atraso_registro_min` = parada_inicio → aberto_em;
- `nivel` / `espera_min` (only while active).

**Alert level:**
- not aberto → confirmado `azul`, em_atendimento `roxo`, pausado `pausado`;
- aberto + (parada OR wait ≥ escala_min) → `vermelho`;
- wait ≥15 → `laranja`; wait ≥10 → `amarelo`; otherwise `verde`.

**Active ordering:** stopped machines first, then urgency weight, then oldest.

**Escalation (lazy, no scheduler):**
- Every ticket read calls `escalonar(escala_min)`: open tickets with `escalado_em` null and `aberto_em ≤ now − escala_min` get `escalado_em = aberto_em + escala_min`, plus one event "Escalado aos responsáveis alternativos (N min sem confirmação)".
- v2 can keep it lazy or use a job.

**Alerts (`GET /manutencao/alertas`):** polled about every 20s.
- `relevante=false` unless the user is a mechanic, an alternate responsible, on the purchase alert list, or has agenda.
- Returns:
  - `chamados`: open tickets in the user's units; alternates see only escalated ones; sorted stopped first, then longest wait;
  - `pecas`: parts below minimum, for the purchase alert list;
  - `tarefas`: mine or the Mecânico role's, due today or overdue (overdue: with prazo → past `data+prazo`; without → `data < today`);
  - `atrasados`: the mechanic's active tickets past their deadline.

**Parts below minimum:** a `maq_peca_minimos` row with minimo > 0, active part, active `manutencao` stock and active unit, user unit allowed, balance of the part in that stock < minimum. Sorted by saldo/minimo.

**Agenda:**
- Users with `manutencao.agenda` (or admin) are the possible responsibles.
- Create (`agenda`):
  - `tipo`; `titulo`; `data` required; `hora` optional; `hora_fim` > hora (events only in corrections);
  - `importancia` required for tasks;
  - `destino` `usuario` (default self; another person requires `agenda_atribuir`) | `perfil` (Mecânico role pool, no owner) | `todos` (events only);
  - optional machine (sets unit_id); `prazo_dias` 1–365 (tasks only).
  - **Repetition:** `repeticao` + `rep_ate` (> data) + `rep_dias` (0–6, weekly).
    - occurrences until min(rep_ate, data+366d), at most 400;
    - monthly = same day of month, months without that day skipped, at most 13;
    - each occurrence is a row; `serie_id` = id of the first.
- List (`GET /manutencao/tarefas`):
  - Agenda view (no dates): tasks not concluded, or concluded tasks with data ≥ today−30; events with data ≥ today−7.
  - Calendar view: `de`/`ate`, plus tickets finished in the period (with `manutencao.view`, not for `usuario=perfil`).
  - Filters: `usuario` (`perfil` | id → responsible = id OR events for todos/perfil), `tipo`, `importancia`. Limit 2000.
- Ownership for edit actions: the creator, the responsible user, or `agenda_atribuir`.
- Edit (`gerenciar`): escopo `esta` (start date may change) | `serie` (this and later non-concluded occurrences; date unchanged).
- Correct (`corrigir`): title, description, hora, hora_fim; escopo as above.
- Delete (`gerenciar`): esta | serie; pauses deleted too.
- Assume: only a task with destino `perfil` and no owner → owner = me, destino `usuario`.
- Situação (`POST /:id/situacao { acao }`):
  - `iniciar` (pendente→andamento; one active job; sets `iniciado_em`);
  - `pausar` (andamento→pausada, motivo);
  - `retomar` (pausada→andamento; **anyone may resume and becomes the owner**; one active job);
  - `concluir`;
  - `reabrir` (`gerenciar`; →pausada if it was started (time counts as pause) else →pendente).
  - Acting on an ownerless perfil task makes the caller the owner.
  - Allowed for the owner, the creator, `agenda_atribuir`, an ownerless perfil task, or anyone resuming a paused task.
- Computed: `prazoInfo(data, prazo)`, `tempo_trabalhado_min`, `repeticao_label`, `maquina_name`.

**Maintenance home (`GET /manutencao/inicio`):**
- `meu`: my tickets em_atendimento/pausado (with the open pause) and my tasks andamento/pausada.
- `fila` (atender): aberto + confirmado tickets.
- `tarefas` (agenda): pending tasks, mine or ownerless perfil, data ≤ today, overdue first (most overdue first), then agenda order.
- `geral` (view): counts, stopped machines (with active ticket), waiting-for-part tickets, overdue tickets, every active ticket summarised.

**Pause report (`GET /manutencao/pausas?de&ate&unit_id`):** pauses whose start falls in the period (SP date). Skip pauses of deleted tickets. Minutes = start → end (or now). Totals per reason and per machine; `limitado` at 2000.

**Machine and part delete rules:** a machine with tickets is only deactivated. A part with stock moves or ticket usage is only deactivated. A cause used in tickets is only deactivated.

### 10.10 Catalog delete rules
`DELETE /catalog/:type/:id` (type `produtos|fornecedores|insumos`):
1. stock > 0 (insumos) → 400;
2. linked to an open RT or an unfinished plan → 400;
3. has history → deactivate (`result:'inativado'`);
4. otherwise hard delete (`result:'excluido'`; products also lose their components).

Other entities:
- Turnos with users → 409.
- Setores with moves → 409.
- Resíduos with moves → deactivated.
- Units, lines and condições: only deactivated (no delete route).

**New unit** creates 3 stocks: `Insumos Produção`/producao, `Fardos Produzidos`/processo, `Resíduos`/residuos.

**Setores:**
- Only one `recebe_producao` (tipo processo) and one `recebe_caixas` (residuos, registra) per unit. Setting it clears the others.
- Locking (`registra=false`) requires a zero balance on every line and is not allowed for the fardo-receiving stock.
- `PUT config` keeps the stored entrada/saída field config when the body omits it (those fields are edited in `/estoque/config/setor/:id`).

**Resíduo brands:** a brand can belong to only one active resíduo; only one active resíduo may have `outras_marcas`.
**Supplier brands:** only for `componente` insumos. On save, the brands of **active** items are replaced; brands of inactive items are kept.

---

## 11. Bootstrap and seed

**On every boot:**
1. Connect, ensure the schema (v2: run migrations).
2. **If `users` is empty → seed:**
   - roles Administrador (system, every permission) and Encarregado (OPERATOR_PERMISSIONS);
   - the admin user from env;
   - unit `Mr.Cook`; lines `1ª Linha`, `2ª Linha`;
   - per unit, stocks Produção/producao, Seleção/processo, Empacotamento/processo, Resíduos/residuos (note: the "new unit" route uses different names);
   - turnos `1º Turno 06:00–14:00`, `2º Turno 14:00–22:00`;
   - a demo supplier;
   - insumos: Asterix and Markies (MP, Saco/SC, 25kg), Cavaco Padrão (cavaco), Gordura (componente, gordura, Caixa/CX, 20kg), Sal (SC 25), Tempero (PCT 5), Metabisulfito (SC 25);
   - products: Batata Palha (L1, 15kg, PRD-001, all 4 components), Batata Palha Extra Fina (L1, 15kg, PRD-002), Batata Chips (L2, 6kg, PRD-003, without Metabisulfito);
   - if `SEED_DEMO` and there are no RTs: one demo RT with 2 productions + stock entries.
3. Every system role gets every catalog permission.
4. If no role named `Gestor` or `Supervisor` exists → create `Gestor` with its default set (§7).
5. Data fixes (idempotent; remove in v2 once the data is clean):
   - `insumos SET classificacao='cavaco' WHERE classificacao='materia_prima' AND so_qualidade=1`;
   - MP with an empty unit → `tipo_embalagem='Saco', sigla='SC'`;
   - cavaco → `so_qualidade=1, tipo_embalagem='', sigla='', peso=0`.

In v2, make the seed explicit (`npm run seed`) instead of implicit on boot, except for "ensure the admin role has every permission".

---

## 12. Migrating the existing database

**Option A (recommended): keep the PostgreSQL DB and write a baseline migration that matches the current schema.** Then evolve it with normal migrations. Every old one-off data migration below is already applied in production (rows in `app_migrations`). They only matter for a DB that was never upgraded.

| app_migrations name | What it did |
|---|---|
| 2026-09-rt-multiplas-producoes | Backfill `productions.planejamento_id` from `planejamentos.op_id`; plans whose RT is concluded → `concluido`. |
| 2026-09-varias-materias-primas | Drop the unique index on `materia_prima(production_id)`. |
| 2026-10-condicoes-marcas | Create the default condições; move the insumo condition to stock moves and MP rows; merge duplicate potato insumos by name; merge duplicate components by name+weight (different weights renamed "Name 20 kg"; supplier segments updated); clear marca, condição and fornecedor on insumos. |
| 2026-10-estoques-por-tipo | Mark `recebe_producao`; move insumo moves sitting in processo stocks to the producao stock; give Gestor `planning.link`. |
| 2026-10-codigo-planejamento | Backfill plan codes by (plan_date, id). |
| 2026-10-rt-data-fim | Backfill `ops.end_date` (the next day if end < start). |
| 2026-10-perfil-encarregado | Rename role Operador → Encarregado; add `turno.obrigatorio`. |
| 2026-10-manutencao-fase1 | Create the Mecânico role; Encarregado/Operador get `manutencao.abrir`; Gestor gets the agenda permissions. |
| 2026-11-perfis-ajustes | Gestor: `estoque.corrigir`, `manutencao.view`; Encarregado: `productions.edit`; Gestor Operacional: `profile.view`. |
| 2026-11-condicoes-caixas | Existing condições → tipo batata; create the 3 resíduo condições (`sem_acabamento`); the first resíduo with the legacy fat link → `outras_marcas=1`. |
| 2026-11-manutencao-corrigir | Mecânico/Encarregado/Operador get `manutencao.corrigir`. |
| 2026-11-encarregado-ver-manutencao | Encarregado gets `manutencao.view`. |

**Clean-up candidates for v2** (only after confirming with the product owner):
- Drop the `variedades`, `cavacos`, `componentes` and `caixas_vazias` tables.
- Drop the columns `insumos.variedade_marca|condicao|fornecedor_id|legacy_type|legacy_id` (the API still accepts the legacy `variedade_id`/`component_id` payload fields and maps them through `legacy_*`; drop those as well once the frontend stops sending them), `productions.gordura|sal|tempero|cavaco|metabisulfito`, `products.peso_bruto|peso_liquido`, `planejamentos.parent_id|variedade_id`, `materia_prima.variedade_id|marca`, `production_consumptions.component_id`, `fornecedores.doc`, `residuos.insumo_gordura_id`.
- `productions.eq_*` / `ocorrencias*`: legacy data on old productions (now on the RT). Keep them read-only or migrate them to the RT.
- Rename `deletion_audit` → `audit_log`.
- int 0/1 → boolean; text dates → date (keep the API strings).
- `|`-joined lists → arrays or join tables; JSON text → `jsonb` (`setores.config`, `units.resumo_estoque`, `maq_maquinas.linhas`, `maq_config.*`, `stock_conferencias.linhas`, `op_conferencias.linhas`, `production_drafts.payload`, `dashboard_prefs.config`).
- Add foreign keys (none exist today; integrity is enforced in code only) and the missing indexes on `stock_moves`.
- Normalise the role names: the code still accepts `Operador` alongside `Encarregado`, and `Gestor` alongside `Supervisor`. Prefer a role flag such as `is_chao_de_fabrica` over matching names.

---

## 13. HTTP API reference

All routes are JSON under `/api`. Except `/health` and `/auth/login`, every route requires the `Bearer` token. In the **Perm** column, `any(a,b)` means any of them is enough and `auth` means any logged-in user. 🔒T = turno-obrigatório gate (§9.2).

### 13.1 Health & auth
| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | /health | — | `{ ok, service, time }` |
| POST | /auth/login | — | `{email,password}` → `{token,user}` |
| GET | /auth/me | auth | `{user}` |
| PUT | /auth/me | auth | `{name?, current_password?, new_password? (≥4)}`. Not allowed in ver-como. Audited (`meu_perfil`). |
| GET | /auth/ver-como/perfis | admin or perfil.ver_como | non-system roles |
| POST | /auth/ver-como/perfil/:id | same | `{token, perfil}` (1h) |
| POST | /auth/ver-como/sair | auth | audits the end |
| POST | /auth/create-user-unsafe | env flag | **remove** |

### 13.2 Administration
| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | /permissions | roles.view | the catalog |
| GET | /roles | roles.view | each with `permissions[]`, `users_count` |
| POST | /roles | roles.manage | `{name, description, permissions[]}` |
| PUT | /roles/:id | roles.manage | partial; permissions replace the whole set |
| DELETE | /roles/:id | roles.manage | |
| GET | /users | users.view | not deleted; `{id,name,email,active,role_id,role_name,allowed_lines,unit_ids,setor_ids,turno_*,created_at}` |
| POST | /users | users.manage | `{name,email,password,role_id,turno_id,lines,units,setores}` |
| PUT | /users/:id | users.manage | partial, `+active,+password` |
| DELETE | /users/:id | users.manage | `{justification}` |
| GET | /audit | audit.view | §9.1 |

### 13.3 Catalog
GET routes require auth only. Every write requires `catalog.manage`. `?all=1` includes inactive rows.
| Method | Path | Notes |
|---|---|---|
| GET/POST | /insumos, PUT /insumos/:id | `?classificacao=`. Body `{name, classificacao, uso_rendimento, tipo_embalagem, peso, active}`. Output includes `unit`. |
| GET | /embalagens | UoM list |
| GET | /variedades, /componentes, /cavacos | filtered insumo views (legacy shapes) |
| DELETE | /catalog/:type/:id | `produtos\|fornecedores\|insumos` → `{result,name}` |
| GET/POST, PUT /:id | /units, /lines | `{name, active}`. POST unit creates 3 stocks. |
| GET/POST, PUT /:id | /condicoes | `{name, tipos[], active}` → also returns `tipos_item` |
| GET/POST, PUT/DELETE /:id | /turnos | `{name,start_time,end_time,active}`; list includes `users_count` |
| GET/POST, PUT/DELETE /:id | /setores | `?unit_id`. Body `{unit_id,name,tipo,registra,recebe_producao,recebe_caixas,config,active}` |
| GET/POST, PUT/DELETE /:id | /residuos | `{name,unidade_medida,marcas[],outras_marcas,active}`; list includes `marcas_gordura` |
| GET/POST, PUT /:id | /fornecedores | `{name,obs,segmentos[],marcas[{insumo_id,name}],active}` |
| GET/POST, PUT /:id | /products | `{name,line_id,peso_fardo,codigo,components[insumo_id],active}`; output includes `line_name`, `components[{id,name}]` |

### 13.4 Production / RT
| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | /my-lines | auth | active lines |
| GET | /inicio | auth | §10.8 |
| GET | /dashboard | dashboard.view | `?date \| from&to, line_id, operator` |
| GET/PUT | /dashboard/prefs | dashboard.view | `{config}` |
| GET | /painel | lancamentos.view | §10.8 |
| GET/PUT | /painel/prefs | lancamentos.view | `{config:{cards[]}}` |
| GET | /lancamentos | lancamentos.view | `?date&status`; accessible RTs with names + totals |
| GET | /lancamentos/responsaveis | lancamentos.view | active users if `can_locked`, else [] |
| GET | /lancamentos/operadores | lancamentos.create | Encarregados if `assign`, else [] |
| POST | /lancamentos | lancamentos.create | `{unit_id,turno_id,responsible_user_id?}`; blocked for turno.obrigatorio |
| POST | /lancamentos/iniciar-turno/preparar | lancamentos.create | → `{setores[]}` |
| POST | /lancamentos/iniciar-turno | lancamentos.create | + `conferencias[]` |
| GET | /lancamentos/:id | lancamentos.view | lpDetail |
| GET | /lancamentos/:id/saldos | lancamentos.view | production-stock balances for the form: `{setor_id, saldos{item_id:sum}, linhas[]}` |
| GET | /lancamentos/:id/planejamentos | lancamentos.create | assumable plans of the RT day + unit |
| PUT | /lancamentos/:id | any(edit,correct) | §10.1 |
| POST | /lancamentos/:opId/productions | any(productions.create, lancamentos.correct) 🔒T | §10.2 |
| PUT | /productions/:id | any(productions.edit, lancamentos.correct) 🔒T | |
| DELETE | /productions/:id | any(productions.delete, lancamentos.correct) 🔒T | |
| GET | /lancamentos/:id/vinculo | planning.link | |
| POST | /lancamentos/:id/vincular | planning.link | |
| POST | /lancamentos/:id/vinculo/trocar | planning.link | |
| POST | /lancamentos/:id/horario | planning.link | `{start_date,start_time,end_date?,end_time?}` |
| POST | /lancamentos/:id/finalize | lancamentos.finalize | `{equipe,ocorrencias,ocorrencia_outro,ocorrencias_obs,cavaco}` |
| DELETE | /lancamentos/:id | lancamentos.delete | `{justification}` |
| GET/PUT/DELETE | /lancamentos/:opId/draft | productions.create | `{payload}` |
| GET | /productions | productions.view | every accessible production (heavy; paginate in v2) |
| GET | /reports/:type | reports.view | `dia\|produto_linha\|operador_turno\|perdas\|consumo` |

**Production body:**
```jsonc
{
  "product_id", "planejamento_id"?, "bags", "perda", "start_time", "end_time", "obs",
  "responsible_user_id"?,                     // only honoured with can_locked
  "consumo": [{ "insumo_id", "qty", "marca", "forn_id" }],
  "materias_primas": [{ "insumo_id", "fornecedor_id", "data_entrada", "qualidade", "obs", "qtd_sacos", "condicao_id" }]
}
```

### 13.5 Planning
| Method | Path | Perm |
|---|---|---|
| GET | /planejamento?from&to (default today) | planning.view |
| POST | /planejamento `{plan_date,product_id,insumo_id,unit_id,bags_meta,obs}` | planning.manage |
| PUT | /planejamento/:id | planning.manage |
| PUT | /planejamento/:id/meta `{bags_meta}` | planning.manage |
| PUT | /planejamento/:id/data `{plan_date,justification}` | planning.manage |
| POST | /planejamento/:id/reabrir | planning.manage |
| POST | /planejamento/:id/status `{status,justification}` | planning.status |
| GET | /planejamento/:id/rts | planning.view |
| DELETE | /planejamento/:id | planning.manage |
| POST | /planejamento/:id/assumir `{op_id?}` | lancamentos.create 🔒T |
| POST | /planejamento/:id/finalizar | lancamentos.create |
| POST | /planejamento/:id/liberar | lancamentos.create |

### 13.6 Stock
| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | /estoque/setores?todos=1 | estoque.view | + `tipos` (labels) |
| GET | /estoque/items?setor_id | estoque.view | movable items of the stock |
| GET | /estoque/saldos?setor_id | estoque.view | |
| GET | /estoque/moves?setor_id&item_kind&item_id&line_id&marca&forn_id&condicao_id&tamanho | estoque.view | |
| GET | /estoque/comprovante/:id | estoque.view | |
| GET | /estoque/historico | estoque.view | last 500 |
| GET | /estoque/resumo?unit_id | estoque.view | |
| GET/PUT | /estoque/resumo/config | estoque.resumo | PUT `{unit_id, indicadores[] \| padrao:true}` |
| POST | /estoque/move | estoque.manage 🔒T | see body below |
| PUT | /estoque/moves/:id/custo | custos.lancar | `{valor_unit,frete,doc_num,comprador_id,descarga_unit,comissao_unit}` |
| POST | /estoque/transfer | estoque.manage 🔒T | `{item_kind,item_id,marca,forn_id,condicao_id,tamanho,from_setor_id,to_setor_id,qty,move_date,motivo}` |
| POST | /estoque/correct | any(estoque.corrigir, estoque.items) 🔒T | `{move_id,qty_correta,motivo,obs,confirmar}` |
| POST | /estoque/move/:id/trocar-item | same 🔒T | `{target,marca,forn_id,condicao_id,motivo,confirmar}` |
| POST | /estoque/move/:id/fornecedor | same 🔒T | `{forn_id,motivo}` |
| POST | /estoque/card/edit | estoque.items 🔒T | §10.4 |
| POST | /estoque/card/delete | estoque.items 🔒T | |
| GET | /estoque/report | reports.view | §10.8 |
| POST | /estoque/conferencia/abrir | any(estoque.conferir, lancamentos.create) | `{setor_id}` → `{setor,saldos,items,conferencia}` |
| POST | /estoque/conferencia/ping | same | → `{saldos}` |
| POST | /estoque/conferencia/liberar | same | |
| PUT | /estoque/conferencia/rascunho | same | `{setor_id,linhas,obs}` |
| POST | /estoque/conferencia/descartar | same | |
| POST | /estoque/conferencia/ajustar | estoque.conferir_ajuste | `{setor_id,linhas,todas?,obs}` |
| POST | /estoque/conferencia/finalizar | estoque.conferir | → `{doc}` |
| GET | /estoque/config | estoque.config | units, items, descarga, buyers, users, stocks (with config), every stock, every unit |
| PUT | /estoque/config/setor/:id | estoque.config | `{entrada,saida}` |
| PUT | /estoque/config/descarga | custos.config | `{unit_id, itens[{item_id,valor,comissao}]}` |
| POST | /estoque/config/compradores | custos.config | `{user_id,comissao}` |
| PUT | /estoque/config/compradores/:id | custos.config | `{comissao,active}` |
| GET | /estoque/compra-cfg?setor_id | estoque.view | items with descarga/comissão + active buyers (values only with custos.view) |

**Move body:**
```jsonc
{
  "setor_id", "kind": "entrada|saida", "item_kind", "item_id", "marca", "forn_id", "condicao_id", "tamanho",
  "qty", "move_date", "tipo": "manual|outro", "motivo_tipo", "motivo", "obs",
  "origem": { "kind", "unit_id", "setor_id", "forn_id", "text" },
  "destino": { "kind", "unit_id", "setor_id", "forn_id", "text" },
  "doc_num", "valor_unit", "frete", "comprador_id", "descarga_unit", "comissao_unit"
}
```

### 13.7 Costing
| Method | Path | Perm |
|---|---|---|
| GET | /custos/rt/:opId | custos.view |
| GET | /custos/relatorio?from&to&visao | custos.view |
| GET | /custos/diretos | custos.view |
| GET | /custos/compras?from&to | custos.view |
| GET | /custos/compras-doc/:id | custos.view |
| GET | /custos/pendencias?desde | custos.view |
| GET | /custos/documentos?from&to | custos.view |
| POST | /custos/frete-documento | custos.lancar |
| GET | /custos/config | custos.view |
| PUT | /custos/config `{metodo,semanas,rateio,indiretos,alerta_pct}` | custos.config |
| POST | /custos/departamentos/sugeridos | custos.config |
| POST | /custos/departamentos `{name,line_id}` | custos.config |
| PUT | /custos/departamentos/:id `{name,line_id,active}` | custos.config |
| GET | /custos/indiretos?competencia&unit_id | custos.view |
| POST | /custos/indiretos `{unit_id,departamento_id,competencia,descricao,valor}` | custos.config |
| DELETE | /custos/indiretos/:id | custos.config |
| GET | /custos/preco | custos.view |
| PUT | /custos/preco/linha/:lineId `{impostos,despesas,margem}` | custos.config |
| PUT | /custos/preco/produto/:id `{preco_atual}` | custos.config |

### 13.8 Maintenance
| Method | Path | Perm |
|---|---|---|
| GET | /manutencao/ref | any(view, abrir, atender, cadastros, config) |
| GET | /manutencao/maquinas?all | any(cadastros, view) |
| POST, PUT /:id, DELETE /:id | /manutencao/maquinas `{unit_id,setor_id,name,codigo,linhas[],pecas[],horas_iniciais,obs,active}` | cadastros |
| POST | /manutencao/maquinas/:id/funcionando | atender |
| GET | /manutencao/causas?all | any(config, view) |
| POST, PUT /:id, DELETE /:id | /manutencao/causas `{name,active}` | config |
| GET | /manutencao/pecas?all | any(cadastros, view) (with `maquinas`, `minimos`, `saldo_total`) |
| POST, PUT /:id, DELETE /:id | /manutencao/pecas `{name,codigo,unidade_medida,maquinas[],minimos[{setor_id,minimo}],active}` | cadastros |
| GET/PUT | /manutencao/config `{responsaveis_alt[],alerta_compra_users[],escala_min,prazos{}}` | config |
| GET | /manutencao/chamados?status=ativos\|historico&unit_id&maquina_id&meus&de&ate (limit 500) | view |
| GET | /manutencao/meus-chamados (last 200) | abrir |
| GET | /manutencao/chamados/:id → `{chamado, eventos, pecas, pausas, escala_min, prazos}` | any(view, abrir) (abrir-only users see only their own) |
| POST | /manutencao/chamados `{maquina_id,situacao,urgencia,descricao,parou_as,peca_id}` | abrir |
| POST | /manutencao/chamados/:id/confirmar `{urgencia?,prazo_dias?}` | atender |
| POST | /manutencao/chamados/:id/iniciar | atender |
| POST | /manutencao/chamados/:id/urgencia `{urgencia}` | atender |
| POST | /manutencao/chamados/:id/pausar `{motivo,obs}` | atender |
| POST | /manutencao/chamados/:id/retomar | atender |
| POST | /manutencao/chamados/:id/finalizar `{causa_id,causa_outro,servico,situacao_final,parada_min,obs,pecas[]}` | atender |
| POST | /manutencao/chamados/:id/cancelar `{motivo}` | any(abrir, atender, gerenciar) |
| PUT | /manutencao/chamados/:id | any(corrigir, gerenciar) |
| POST | /manutencao/chamados/:id/reabrir `{motivo}` | gerenciar |
| POST | /manutencao/chamados/:id/excluir `{justificativa}` | gerenciar |
| GET | /manutencao/painel?unit_id | view |
| GET | /manutencao/alertas | auth |
| GET | /manutencao/inicio | any(view, atender, agenda) |
| GET | /manutencao/pausas?de&ate&unit_id | view |
| GET | /manutencao/agenda/usuarios | agenda |
| GET | /manutencao/tarefas?de&ate&usuario&tipo&importancia | agenda |
| POST | /manutencao/tarefas `{tipo,titulo,descricao,data,hora,hora_fim,importancia,destino,responsavel_id,maquina_id,prazo_dias,repeticao,rep_ate,rep_dias[]}` | agenda |
| PUT | /manutencao/tarefas/:id `{…, escopo: esta\|serie}` | gerenciar |
| PUT | /manutencao/tarefas/:id/corrigir `{titulo,descricao,hora,hora_fim,escopo}` | any(corrigir, gerenciar) |
| GET | /manutencao/tarefas/:id/pausas | agenda |
| DELETE | /manutencao/tarefas/:id?escopo=serie | gerenciar |
| POST | /manutencao/tarefas/:id/assumir | agenda |
| POST | /manutencao/tarefas/:id/situacao `{acao: iniciar\|pausar\|retomar\|concluir\|reabrir, motivo?, obs?}` | agenda (+gerenciar for reabrir) |

### 13.9 Search
`GET /search?q=` (≥2 chars, LIKE with escaped wildcards) → `{ groups: [{ key, label, items: [{ id, title, sub, type, go? }] }] }`. Groups depend on permissions:
- `rp` (lancamentos.view): RT code or product name, access-checked, max 8;
- `plan` (planning.view): product, line or date, max 8;
- `cad` (catalog.view): products 5, insumos 6, suppliers 4, max 12 in total; `go` = `cad_produtos` | `cad_insumos` | `cad_fornecedores`;
- `user` (users.view): name or email, max 8, `go: 'usuarios'`.

---

## 14. Known problems to fix in v2

1. **`POST /auth/create-user-unsafe`** is an unauthenticated user-creation route. Delete it.
2. **`JWT_SECRET` falls back to a hard-coded dev secret.** Fail at boot in production instead.
3. **SQL injection risks:** `GET /insumos?classificacao=` is whitelisted but string-interpolated; `GET /setores?unit_id=` is interpolated through `Number()`. Use parameters everywhere.
4. **No foreign keys, no migrations** (`synchronize: true`). Add both.
5. **N+1 queries everywhere:** `productionOut`, `planOut`, `/productions`, `/estoque/historico`, dashboard `today_rows`, `/inicio`, `/painel`, costing on every request. Batch them or use SQL aggregates. Consider caching the cost table per request.
6. **Unbounded lists:** `/lancamentos`, `/productions`, `accessibleProdRows` load every RT. Add pagination and date filters.
7. **`/estoque/historico` is not scoped** to the user's units or stocks.
8. **`user_lines` is stored but never enforced.** Decide whether to enforce it or drop it.
9. **Role logic depends on role names** (`Encarregado`/`Operador`, `Gestor`/`Supervisor`, `Mecânico`). Replace with flags.
10. **Escalation runs on read** (every maintenance GET writes). Consider a scheduled job.
11. **Implicit seed on boot.** Make it explicit.
12. **`deletion_audit` naming**, int booleans, text dates, `|` lists and JSON in text columns (§12).
13. **Inconsistent default stock names** between the seed (`Produção`, `Seleção`, `Empacotamento`, `Resíduos`) and new-unit creation (`Insumos Produção`, `Fardos Produzidos`, `Resíduos`).
14. **Responses mix shapes** (`{item}`, `{product}`, `{lancamento}`, `{ok:true}`). Keep them while the current frontend is in use; standardise in a later API version.
15. Money in `double precision`: consider `numeric(14,4)`.

---

## 15. Deployment

Same target as today (see `../mrcook-producao-backend/DEPLOY-VPS.md`):
- Ubuntu VPS, Node 20, PostgreSQL, pm2 (`ecosystem.config.cjs`, 1 fork instance), Nginx reverse proxy, Let's Encrypt.
- Domains: `api.<domain>` (backend), `app.<domain>` (frontend). `CORS_ORIGIN` = the exact frontend origin.
- Docker alternative: multi-stage `node:20-slim`, `npm ci --omit=dev`, `EXPOSE 3001`, `CMD node dist/server.js`.
- Health check: `GET /api/health` → `{ ok: true }`.
- Backups: a daily `pg_dump` (cron).
- Checklist: strong `JWT_SECRET` (`openssl rand -hex 32`), strong DB and admin passwords (change the admin password at first login), `SEED_DEMO=false`, HTTPS, firewall allowing only 22/80/443, `.env` never committed.
