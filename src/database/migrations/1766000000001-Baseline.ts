import type { MigrationInterface, QueryRunner } from 'typeorm'
import { converge, type DataStep } from '../converge'

/**
 * The whole v2 schema (MIGRATION.md §3): 26 enums, 52 tables, every PK/FK/CHECK/index.
 * Written by hand: lower() uniques, partial uniques and NULLS NOT DISTINCT are not expressible in decorators.
 * Frozen once applied: change the schema in a new migration. Needs PostgreSQL >= 15.
 *
 * Runs as an "upsert" (see converge.ts): on an empty DB it creates everything; on the v1 DB it converts the
 * existing tables in place, keeping their rows, and fails if the result is not exactly this schema.
 */
export class Baseline1766000000001 implements MigrationInterface {
	name = 'Baseline1766000000001'

	async up(q: QueryRunner): Promise<void> {
		await converge(q, {
			enums: ENUMS,
			tables: [ACCESS, CATALOG, RTS, PLANNING, PRODUCTIONS, MAINTENANCE, STOCK, MAINTENANCE_STOCK, COSTING],
			seeds: [
				`INSERT INTO maq_config DEFAULT VALUES ON CONFLICT DO NOTHING`,
				`INSERT INTO cus_config DEFAULT VALUES ON CONFLICT DO NOTHING`,
			],
			tableNames: TABLES,
			renameTables: V1_TABLE_RENAMES,
			renameColumns: V1_COLUMN_RENAMES,
			dataSteps: V1_DATA_STEPS,
		})
	}

	/** Drops every v2 table, converted v1 data included. */
	async down(q: QueryRunner): Promise<void> {
		await q.query(`DROP TABLE IF EXISTS ${[...TABLES].reverse().join(', ')} CASCADE`)
		await q.query(`DROP TYPE IF EXISTS ${ENUM_NAMES.join(', ')}`)
	}
}

const ENUM_NAMES = [
	'insumo_classificacao', 'insumo_uso_rendimento', 'item_tipo', 'setor_tipo', 'rt_status', 'qualidade',
	'plan_status', 'item_kind', 'move_kind', 'move_tipo', 'motivo_tipo', 'ponta_kind', 'tamanho',
	'conferencia_tipo', 'custo_metodo', 'custo_rateio', 'maquina_situacao', 'urgencia', 'chamado_status',
	'motivo_pausa', 'tarefa_tipo', 'tarefa_status', 'importancia', 'tarefa_destino', 'repeticao', 'maq_config_papel',
]

const TABLES = [
	'roles', 'role_permissions', 'turnos', 'units', 'lines', 'setores', 'users', 'user_units', 'user_setores',
	'user_preferences', 'audit_logs',
	'condicoes', 'insumos', 'products', 'product_components', 'fornecedores', 'fornecedor_segmentos',
	'fornecedor_marcas', 'residuos', 'residuo_marcas',
	'rts', 'rt_counters', 'rt_conferencias',
	'planejamentos',
	'productions', 'production_consumptions', 'production_materias_primas', 'production_drafts',
	'maq_maquinas', 'maq_maquina_linhas', 'maq_causas', 'maq_pecas', 'maq_peca_vinculos', 'maq_peca_minimos',
	'maq_chamados', 'maq_chamado_eventos',
	'stock_lines', 'stock_moves', 'stock_conferencias', 'stock_line_checks', 'est_descarga', 'est_compradores',
	'maq_chamado_pecas', 'maq_tarefas', 'maq_pausas', 'maq_config', 'maq_config_users',
	'cus_config', 'cus_departamentos', 'cus_indiretos', 'cus_preco_linha', 'cus_preco_produto',
]

/* v1 → v2 (MIGRATION.md §6): renamed tables keep their rows. */
const V1_TABLE_RENAMES: Record<string, string> = {
	ops: 'rts',
	op_counters: 'rt_counters',
	op_conferencias: 'rt_conferencias',
	materia_prima: 'production_materias_primas',
	deletion_audit: 'audit_logs',
	dashboard_prefs: 'user_preferences',
}

const V1_COLUMN_RENAMES: Record<string, Record<string, string>> = {
	productions: { op_id: 'rt_id' },
	planejamentos: { op_id: 'rt_id' },
	production_drafts: { op_id: 'rt_id' },
	rt_conferencias: { op_id: 'rt_id' },
	production_consumptions: { forn_id: 'fornecedor_id' },
	stock_moves: { op_id: 'rt_id', orig_forn_id: 'orig_fornecedor_id', dest_forn_id: 'dest_fornecedor_id' },
	maq_chamado_pecas: { move_id: 'stock_move_id' },
}

/** v1 data that moves to a new place. Each runs only when its source columns exist. */
const V1_DATA_STEPS: DataStep[] = [
	// SPEC §11 boot fixes: cavaco is "quality only"
	{
		requires: ['insumos.so_qualidade', 'insumos.classificacao'],
		sql: `UPDATE insumos SET classificacao = 'cavaco' WHERE classificacao = 'materia_prima' AND so_qualidade;
		      UPDATE insumos SET so_qualidade = (classificacao = 'cavaco') WHERE so_qualidade <> (classificacao = 'cavaco')`,
	},
	// Product code: auto when blank (PRD-001)
	{
		requires: ['products.codigo'],
		sql: `UPDATE products SET codigo = 'PRD-' || lpad(id::text, 3, '0') WHERE coalesce(btrim(codigo), '') = ''`,
	},
	// v1 conditions were all for potatoes
	{ requires: ['condicoes.tipos'], sql: `UPDATE condicoes SET tipos = '{batata}' WHERE tipos IS NULL OR cardinality(tipos) = 0` },
	// deleted=1 → deleted_at, and the e-mail gets its "excluido-{id}-" prefix removed
	{
		requires: ['users.deleted', 'users.deleted_at'],
		sql: `UPDATE users SET deleted_at = now(), active = false, email = regexp_replace(email, '^excluido-[0-9]+-', '')
		       WHERE deleted = 1 AND deleted_at IS NULL`,
	},
	// "a|b" segments → rows
	{
		requires: ['fornecedores.segmentos'],
		sql: `INSERT INTO fornecedor_segmentos (fornecedor_id, segmento)
		      SELECT DISTINCT f.id, left(btrim(s), 80) FROM fornecedores f, unnest(string_to_array(f.segmentos, '|')) s
		       WHERE btrim(s) <> ''
		         AND NOT EXISTS (SELECT 1 FROM fornecedor_segmentos x WHERE x.fornecedor_id = f.id AND x.segmento = left(btrim(s), 80))`,
	},
	// machine lines JSON → join table
	{
		requires: ['maq_maquinas.linhas'],
		sql: `INSERT INTO maq_maquina_linhas (maquina_id, line_id)
		      SELECT DISTINCT m.id, l::int FROM maq_maquinas m, jsonb_array_elements_text(NULLIF(btrim(m.linhas), '')::jsonb) l
		       WHERE l ~ '^[0-9]+$' AND EXISTS (SELECT 1 FROM lines WHERE id = l::int)
		         AND NOT EXISTS (SELECT 1 FROM maq_maquina_linhas x WHERE x.maquina_id = m.id AND x.line_id = l::int)`,
	},
	// maintenance config: single row id 1; user lists JSON → join table
	{
		requires: ['maq_config.id'],
		sql: `UPDATE maq_config SET id = 1 WHERE id <> 1 AND (SELECT count(*) FROM maq_config) = 1`,
	},
	{
		requires: ['maq_config.responsaveis_alt', 'maq_config.alerta_compra_users'],
		sql: `INSERT INTO maq_config_users (user_id, papel)
		      SELECT DISTINCT u::int, p.papel::maq_config_papel
		        FROM maq_config c,
		             LATERAL (VALUES ('responsavel_alt', c.responsaveis_alt), ('alerta_compra', c.alerta_compra_users)) p (papel, list),
		             jsonb_array_elements_text(NULLIF(btrim(p.list), '')::jsonb) u
		       WHERE u ~ '^[0-9]+$' AND EXISTS (SELECT 1 FROM users WHERE id = u::int)
		         AND NOT EXISTS (SELECT 1 FROM maq_config_users x WHERE x.user_id = u::int AND x.papel = p.papel::maq_config_papel)`,
	},
	// dashboard prefs JSON text → the two jsonb columns
	{
		requires: ['user_preferences.config'],
		sql: `UPDATE user_preferences
		         SET dashboard = NULLIF(btrim(config), '')::jsonb - 'painel',
		             painel = COALESCE(NULLIF(btrim(config), '')::jsonb -> 'painel', '{"cards":[]}'::jsonb)
		       WHERE btrim(config) <> ''`,
	},
	// v1 stock moves would need stock_lines built from their item tuples: that is the import's job (§6.2.11)
	{
		requires: ['stock_moves.item_kind'],
		sql: `DO $$ BEGIN
		        IF EXISTS (SELECT 1 FROM stock_moves) THEN
		          RAISE EXCEPTION 'stock_moves has v1 rows: convert them with the import (MIGRATION.md §6) before this migration';
		        END IF;
		      END $$`,
	},
]

/* §3.0 */
const ENUMS = `
CREATE TYPE insumo_classificacao  AS ENUM ('materia_prima', 'cavaco', 'componente');
CREATE TYPE insumo_uso_rendimento AS ENUM ('nao', 'batata', 'gordura');
CREATE TYPE item_tipo             AS ENUM ('batata', 'componente', 'fardo', 'residuo', 'peca');
CREATE TYPE setor_tipo            AS ENUM ('producao', 'processo', 'residuos', 'manutencao');
CREATE TYPE rt_status             AS ENUM ('andamento', 'concluida');
CREATE TYPE qualidade             AS ENUM ('Excelente', 'Boa', 'Regular', 'Ruim');
CREATE TYPE plan_status           AS ENUM ('planejado', 'incompleto', 'concluido');
CREATE TYPE item_kind             AS ENUM ('insumo', 'produto', 'residuo', 'peca');
CREATE TYPE move_kind             AS ENUM ('entrada', 'saida');
CREATE TYPE move_tipo             AS ENUM ('manual', 'outro', 'baixa_producao', 'gordura_vazia', 'entrada_producao',
                                           'transferencia', 'correcao', 'ajuste', 'conferencia',
                                           'baixa_manutencao', 'estorno_manutencao');
CREATE TYPE motivo_tipo           AS ENUM ('compra', 'devolucao', 'ajuste', 'outro', 'consumo', 'venda', 'perda', 'devolucao_forn');
CREATE TYPE ponta_kind            AS ENUM ('setor', 'unidade', 'fabrica', 'fornecedor', 'producao', 'outro', 'venda');
CREATE TYPE tamanho               AS ENUM ('G', 'M', 'P');
CREATE TYPE conferencia_tipo      AS ENUM ('insumos', 'fardos');
CREATE TYPE custo_metodo          AS ENUM ('semanal', 'medio');
CREATE TYPE custo_rateio          AS ENUM ('kg', 'fardos');
CREATE TYPE maquina_situacao      AS ENUM ('funcionando', 'parada');
CREATE TYPE urgencia              AS ENUM ('baixa', 'media', 'alta', 'critica');
CREATE TYPE chamado_status        AS ENUM ('aberto', 'confirmado', 'em_atendimento', 'pausado', 'finalizado', 'cancelado');
CREATE TYPE motivo_pausa          AS ENUM ('peca', 'outro_chamado', 'fim_turno', 'outro', 'reaberto');
CREATE TYPE tarefa_tipo           AS ENUM ('tarefa', 'evento');
CREATE TYPE tarefa_status         AS ENUM ('pendente', 'andamento', 'pausada', 'concluida');
CREATE TYPE importancia           AS ENUM ('alta', 'media', 'baixa');
CREATE TYPE tarefa_destino        AS ENUM ('usuario', 'perfil', 'todos');
CREATE TYPE repeticao             AS ENUM ('diaria', 'semanal', 'mensal');
CREATE TYPE maq_config_papel      AS ENUM ('responsavel_alt', 'alerta_compra');
`

/* §3.1, plus the catalog tables users point at */
const ACCESS = `
CREATE TABLE roles (
  id          int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        varchar(80) NOT NULL,
  description text NOT NULL DEFAULT '',
  is_system   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_roles_name ON roles (lower(name));

CREATE TABLE role_permissions (
  role_id        int NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  permission_key varchar(60) NOT NULL,
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE turnos (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       varchar(80) NOT NULL,
  start_time time NOT NULL,
  end_time   time NOT NULL,
  active     boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX uq_turnos_name ON turnos (lower(name));

CREATE TABLE units (
  id             int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           varchar(120) NOT NULL,
  active         boolean NOT NULL DEFAULT true,
  resumo_estoque jsonb
);
CREATE UNIQUE INDEX uq_units_name ON units (lower(name));

CREATE TABLE lines (
  id     int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name   varchar(120) NOT NULL,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX uq_lines_name ON lines (lower(name));

CREATE TABLE setores (
  id              int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit_id         int NOT NULL REFERENCES units (id) ON DELETE RESTRICT,
  name            varchar(80) NOT NULL,
  tipo            setor_tipo NOT NULL,
  active          boolean NOT NULL DEFAULT true,
  registra        boolean NOT NULL DEFAULT true,
  recebe_producao boolean NOT NULL DEFAULT false,
  recebe_caixas   boolean NOT NULL DEFAULT false,
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT ck_setores_recebe_producao CHECK (NOT recebe_producao OR tipo = 'processo'),
  CONSTRAINT ck_setores_recebe_caixas   CHECK (NOT recebe_caixas OR tipo = 'residuos')
);
CREATE UNIQUE INDEX uq_setores_unit_name       ON setores (unit_id, lower(name));
CREATE UNIQUE INDEX uq_setores_recebe_producao ON setores (unit_id) WHERE recebe_producao;
CREATE UNIQUE INDEX uq_setores_recebe_caixas   ON setores (unit_id) WHERE recebe_caixas;

CREATE TABLE users (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          varchar(120) NOT NULL,
  email         varchar(160) NOT NULL,
  password_hash text NOT NULL,
  role_id       int REFERENCES roles (id) ON DELETE RESTRICT,
  turno_id      int REFERENCES turnos (id) ON DELETE SET NULL,
  active        boolean NOT NULL DEFAULT true,
  deleted_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_users_email ON users (lower(email)) WHERE deleted_at IS NULL;
CREATE INDEX idx_users_role_id ON users (role_id);

CREATE TABLE user_units (
  user_id int NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  unit_id int NOT NULL REFERENCES units (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, unit_id)
);

CREATE TABLE user_setores (
  user_id  int NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  setor_id int NOT NULL REFERENCES setores (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, setor_id)
);

CREATE TABLE user_preferences (
  user_id    int PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  dashboard  jsonb NOT NULL DEFAULT '{}'::jsonb,
  painel     jsonb NOT NULL DEFAULT '{"cards":[]}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity        varchar(60) NOT NULL,
  entity_code   text NOT NULL,
  action        varchar(80) NOT NULL,
  details       text NOT NULL DEFAULT '',
  justification text NOT NULL DEFAULT '',
  user_id       int REFERENCES users (id) ON DELETE SET NULL,
  user_name     varchar(160) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_logs_entity     ON audit_logs (entity);
CREATE INDEX idx_audit_logs_created_at ON audit_logs (created_at DESC);
`

/* §3.2 */
const CATALOG = `
CREATE TABLE condicoes (
  id     int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name   varchar(80) NOT NULL,
  codigo varchar(40) UNIQUE,
  tipos  item_tipo[] NOT NULL,
  active boolean NOT NULL DEFAULT true,
  CONSTRAINT ck_condicoes_tipos CHECK (cardinality(tipos) >= 1)
);
CREATE UNIQUE INDEX uq_condicoes_name ON condicoes (lower(name));

CREATE TABLE insumos (
  id             int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           varchar(120) NOT NULL,
  classificacao  insumo_classificacao NOT NULL DEFAULT 'componente',
  uso_rendimento insumo_uso_rendimento NOT NULL DEFAULT 'nao',
  tipo_embalagem varchar(30),
  sigla          varchar(5),
  peso           numeric(12,3) NOT NULL DEFAULT 0,
  so_qualidade   boolean NOT NULL DEFAULT false,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_insumos_so_qualidade CHECK ((classificacao = 'cavaco') = so_qualidade)
);
CREATE INDEX idx_insumos_name ON insumos (name);

CREATE TABLE products (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  codigo     varchar(20) NOT NULL UNIQUE,
  name       varchar(120) NOT NULL,
  line_id    int NOT NULL REFERENCES lines (id) ON DELETE RESTRICT,
  peso_fardo numeric(10,3) NOT NULL,
  active     boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX uq_products_name ON products (lower(name));
CREATE INDEX idx_products_line_id ON products (line_id);

CREATE TABLE product_components (
  product_id int NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  insumo_id  int NOT NULL REFERENCES insumos (id) ON DELETE RESTRICT,
  PRIMARY KEY (product_id, insumo_id)
);
CREATE INDEX idx_product_components_insumo_id ON product_components (insumo_id);

CREATE TABLE fornecedores (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       varchar(160) NOT NULL,
  obs        text NOT NULL DEFAULT '',
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE fornecedor_segmentos (
  fornecedor_id int NOT NULL REFERENCES fornecedores (id) ON DELETE CASCADE,
  segmento      varchar(80) NOT NULL,
  PRIMARY KEY (fornecedor_id, segmento)
);

CREATE TABLE fornecedor_marcas (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fornecedor_id int NOT NULL REFERENCES fornecedores (id) ON DELETE CASCADE,
  insumo_id     int NOT NULL REFERENCES insumos (id) ON DELETE CASCADE,
  name          varchar(80) NOT NULL
);
CREATE UNIQUE INDEX uq_fornecedor_marcas ON fornecedor_marcas (fornecedor_id, insumo_id, lower(name));
CREATE INDEX idx_fornecedor_marcas_insumo_id ON fornecedor_marcas (insumo_id);

CREATE TABLE residuos (
  id             int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           varchar(120) NOT NULL,
  unidade_medida varchar(5) NOT NULL DEFAULT 'CX',
  outras_marcas  boolean NOT NULL DEFAULT false,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
-- only one active "Sem marca / outras marcas" resíduo
CREATE UNIQUE INDEX uq_residuos_outras_marcas ON residuos (outras_marcas) WHERE outras_marcas AND active;

CREATE TABLE residuo_marcas (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  residuo_id int NOT NULL REFERENCES residuos (id) ON DELETE CASCADE,
  marca      varchar(80) NOT NULL
);
CREATE UNIQUE INDEX uq_residuo_marcas ON residuo_marcas (residuo_id, lower(marca));
`

/* §3.3 (RT) */
const RTS = `
CREATE TABLE rts (
  id                  int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                varchar(20) NOT NULL UNIQUE,
  op_date             date NOT NULL,
  end_date            date,
  start_time          time NOT NULL,
  end_time            time,
  unit_id             int NOT NULL REFERENCES units (id) ON DELETE RESTRICT,
  turno_id            int REFERENCES turnos (id) ON DELETE SET NULL,
  responsible_user_id int NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  status              rt_status NOT NULL DEFAULT 'andamento',
  eq_escalados        int CHECK (eq_escalados >= 0),
  eq_presentes        int CHECK (eq_presentes >= 0),
  eq_faltas           int CHECK (eq_faltas >= 0),
  eq_atrasos          int CHECK (eq_atrasos >= 0),
  eq_motivo           text,
  ocorrencias         text[] NOT NULL DEFAULT '{}',
  ocorrencia_outro    text,
  ocorrencias_obs     text,
  cav_insumo_id       int REFERENCES insumos (id) ON DELETE SET NULL,
  cav_fornecedor_id   int REFERENCES fornecedores (id) ON DELETE SET NULL,
  cav_qualidade       qualidade,
  cav_obs             text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_rts_op_date ON rts (op_date);
CREATE INDEX idx_rts_status  ON rts (status);
CREATE INDEX idx_rts_unit_id ON rts (unit_id);
-- one open RT per person
CREATE UNIQUE INDEX uq_rts_open_per_user ON rts (responsible_user_id) WHERE status = 'andamento';

CREATE TABLE rt_counters (
  op_date  date PRIMARY KEY,
  last_seq int NOT NULL DEFAULT 0
);

CREATE TABLE rt_conferencias (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rt_id         int NOT NULL REFERENCES rts (id) ON DELETE CASCADE,
  setor_id      int REFERENCES setores (id) ON DELETE SET NULL,
  setor_name    varchar(80) NOT NULL,
  tipo          conferencia_tipo NOT NULL,
  conferido_por varchar(160) NOT NULL,
  conferido_em  timestamptz NOT NULL DEFAULT now(),
  linhas        jsonb NOT NULL DEFAULT '[]'::jsonb,
  obs           text NOT NULL DEFAULT ''
);
CREATE INDEX idx_rt_conferencias_rt_id ON rt_conferencias (rt_id);
`

/* §3.4 */
const PLANNING = `
CREATE TABLE planejamentos (
  id               int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code             varchar(20) NOT NULL UNIQUE,
  plan_date        date NOT NULL,
  product_id       int NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  line_id          int NOT NULL REFERENCES lines (id) ON DELETE RESTRICT,
  insumo_id        int REFERENCES insumos (id) ON DELETE SET NULL,
  unit_id          int REFERENCES units (id) ON DELETE SET NULL,
  bags_meta        numeric(10,2) NOT NULL CHECK (bags_meta > 0),
  kg_meta          numeric(12,3) NOT NULL,
  status           plan_status NOT NULL DEFAULT 'planejado',
  rt_id            int REFERENCES rts (id) ON DELETE SET NULL,
  assumed_by       int REFERENCES users (id) ON DELETE SET NULL,
  assumed_turno_id int REFERENCES turnos (id) ON DELETE SET NULL,
  obs              text,
  created_by       int REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_planejamentos_plan_date ON planejamentos (plan_date);
CREATE INDEX idx_planejamentos_rt_id     ON planejamentos (rt_id);
-- one running plan per person
CREATE UNIQUE INDEX uq_planejamentos_assumed_by ON planejamentos (assumed_by) WHERE assumed_by IS NOT NULL;
`

/* §3.3 (productions) */
const PRODUCTIONS = `
CREATE TABLE productions (
  id                  int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rt_id               int NOT NULL REFERENCES rts (id) ON DELETE CASCADE,
  planejamento_id     int REFERENCES planejamentos (id) ON DELETE SET NULL,
  product_id          int NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  line_id             int NOT NULL REFERENCES lines (id) ON DELETE RESTRICT,
  responsible_user_id int REFERENCES users (id) ON DELETE SET NULL,
  operator_name       varchar(160) NOT NULL,
  turno_id            int REFERENCES turnos (id) ON DELETE SET NULL,
  bags                int NOT NULL CHECK (bags >= 0),
  kg                  numeric(12,3) NOT NULL,
  perda               numeric(12,3) NOT NULL DEFAULT 0,
  start_time          time NOT NULL,
  end_time            time,
  obs                 text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_productions_rt_id           ON productions (rt_id);
CREATE INDEX idx_productions_planejamento_id ON productions (planejamento_id);
CREATE INDEX idx_productions_product_id      ON productions (product_id);

CREATE TABLE production_consumptions (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  production_id int NOT NULL REFERENCES productions (id) ON DELETE CASCADE,
  insumo_id     int NOT NULL REFERENCES insumos (id) ON DELETE RESTRICT,
  qty           numeric(12,3) NOT NULL CHECK (qty > 0),
  marca         varchar(80) NOT NULL DEFAULT '',
  fornecedor_id int REFERENCES fornecedores (id) ON DELETE SET NULL
);
CREATE INDEX idx_production_consumptions_production_id ON production_consumptions (production_id);

CREATE TABLE production_materias_primas (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  production_id int NOT NULL REFERENCES productions (id) ON DELETE CASCADE,
  insumo_id     int NOT NULL REFERENCES insumos (id) ON DELETE RESTRICT,
  fornecedor_id int REFERENCES fornecedores (id) ON DELETE SET NULL,
  condicao_id   int REFERENCES condicoes (id) ON DELETE SET NULL,
  data_entrada  date,
  qualidade     qualidade,
  qtd_sacos     numeric(12,3) NOT NULL DEFAULT 0,
  obs           text NOT NULL DEFAULT '',
  CONSTRAINT ck_pmp_qualidade CHECK (qtd_sacos <= 0 OR qualidade IS NOT NULL)
);
CREATE INDEX idx_production_materias_primas_production_id ON production_materias_primas (production_id);

CREATE TABLE production_drafts (
  user_id    int NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  rt_id      int NOT NULL REFERENCES rts (id) ON DELETE CASCADE,
  payload    jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, rt_id)
);
`

/* §3.7 (what stock points at) */
const MAINTENANCE = `
CREATE TABLE maq_maquinas (
  id             int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit_id        int NOT NULL REFERENCES units (id) ON DELETE RESTRICT,
  setor_id       int REFERENCES setores (id) ON DELETE SET NULL,
  name           varchar(120) NOT NULL,
  codigo         varchar(40) NOT NULL DEFAULT '',
  horas_iniciais numeric(12,1) NOT NULL DEFAULT 0 CHECK (horas_iniciais >= 0),
  obs            text NOT NULL DEFAULT '',
  situacao       maquina_situacao NOT NULL DEFAULT 'funcionando',
  parada_desde   timestamptz,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_maq_maquinas_unit_name ON maq_maquinas (unit_id, lower(name));

CREATE TABLE maq_maquina_linhas (
  maquina_id int NOT NULL REFERENCES maq_maquinas (id) ON DELETE CASCADE,
  line_id    int NOT NULL REFERENCES lines (id) ON DELETE CASCADE,
  PRIMARY KEY (maquina_id, line_id)
);

CREATE TABLE maq_causas (
  id     int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name   varchar(80) NOT NULL,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX uq_maq_causas_name ON maq_causas (lower(name));

CREATE TABLE maq_pecas (
  id             int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           varchar(120) NOT NULL,
  codigo         varchar(40),
  unidade_medida varchar(5) NOT NULL DEFAULT 'UN'
                 -- array literal, not IN (...): its catalog text round-trips, so converge can compare it
                 CHECK (unidade_medida::text = ANY ('{UN,PC,JG,KIT,M,KG,L,CX,PAR}'::text[])),
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_maq_pecas_name   ON maq_pecas (lower(name));
CREATE UNIQUE INDEX uq_maq_pecas_codigo ON maq_pecas (lower(codigo));

CREATE TABLE maq_peca_vinculos (
  peca_id    int NOT NULL REFERENCES maq_pecas (id) ON DELETE CASCADE,
  maquina_id int NOT NULL REFERENCES maq_maquinas (id) ON DELETE CASCADE,
  PRIMARY KEY (peca_id, maquina_id)
);
CREATE INDEX idx_maq_peca_vinculos_maquina_id ON maq_peca_vinculos (maquina_id);

CREATE TABLE maq_peca_minimos (
  peca_id  int NOT NULL REFERENCES maq_pecas (id) ON DELETE CASCADE,
  setor_id int NOT NULL REFERENCES setores (id) ON DELETE CASCADE,
  minimo   numeric(12,3) NOT NULL CHECK (minimo >= 0),
  PRIMARY KEY (peca_id, setor_id)
);

CREATE TABLE maq_chamados (
  id                  int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  codigo              varchar(12) UNIQUE, -- 'CH-00001', written right after the insert
  unit_id             int NOT NULL REFERENCES units (id) ON DELETE RESTRICT,
  maquina_id          int NOT NULL REFERENCES maq_maquinas (id) ON DELETE RESTRICT,
  peca_id             int REFERENCES maq_pecas (id) ON DELETE SET NULL,
  situacao            maquina_situacao NOT NULL,
  urgencia            urgencia NOT NULL,
  descricao           text NOT NULL DEFAULT '',
  status              chamado_status NOT NULL DEFAULT 'aberto',
  prazo_dias          int NOT NULL,
  parada_inicio       timestamptz,
  aberto_por          int NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  aberto_por_nome     varchar(160) NOT NULL,
  aberto_em           timestamptz NOT NULL DEFAULT now(),
  confirmado_por      int REFERENCES users (id) ON DELETE SET NULL,
  confirmado_por_nome varchar(160),
  confirmado_em       timestamptz,
  inicio_por          int REFERENCES users (id) ON DELETE SET NULL,
  inicio_por_nome     varchar(160),
  inicio_em           timestamptz,
  finalizado_por      int REFERENCES users (id) ON DELETE SET NULL,
  finalizado_por_nome varchar(160),
  finalizado_em       timestamptz,
  mecanico_id         int REFERENCES users (id) ON DELETE SET NULL,
  causa_id            int REFERENCES maq_causas (id) ON DELETE RESTRICT,
  causa_outro         text,
  servico             text,
  obs_final           text,
  situacao_final      maquina_situacao,
  parada_min          int,
  escalado_em         timestamptz,
  cancelado_motivo    text,
  pausado_em          timestamptz,
  pausa_min           int NOT NULL DEFAULT 0
);
CREATE INDEX idx_maq_chamados_maquina_id ON maq_chamados (maquina_id);
CREATE INDEX idx_maq_chamados_status     ON maq_chamados (status);
CREATE INDEX idx_maq_chamados_aberto_por ON maq_chamados (aberto_por);
CREATE INDEX idx_maq_chamados_unit_id    ON maq_chamados (unit_id);

CREATE TABLE maq_chamado_eventos (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chamado_id int NOT NULL REFERENCES maq_chamados (id) ON DELETE CASCADE,
  evento     text NOT NULL,
  user_id    int REFERENCES users (id) ON DELETE SET NULL,
  user_name  varchar(160) NOT NULL,
  em         timestamptz NOT NULL DEFAULT now(),
  obs        text NOT NULL DEFAULT ''
);
CREATE INDEX idx_maq_chamado_eventos_chamado_id ON maq_chamado_eventos (chamado_id);
`

/* §3.5 */
const STOCK = `
CREATE TABLE stock_lines (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_kind     item_kind NOT NULL,
  insumo_id     int REFERENCES insumos (id) ON DELETE RESTRICT,
  product_id    int REFERENCES products (id) ON DELETE RESTRICT,
  residuo_id    int REFERENCES residuos (id) ON DELETE RESTRICT,
  peca_id       int REFERENCES maq_pecas (id) ON DELETE RESTRICT,
  line_id       int REFERENCES lines (id) ON DELETE RESTRICT,         -- products only
  marca         varchar(80) NOT NULL DEFAULT '',                       -- components only
  fornecedor_id int REFERENCES fornecedores (id) ON DELETE RESTRICT,   -- components only
  condicao_id   int REFERENCES condicoes (id) ON DELETE RESTRICT,
  tamanho       tamanho,                                               -- resíduos only
  CONSTRAINT ck_stock_lines_item CHECK (
    num_nonnulls(insumo_id, product_id, residuo_id, peca_id) = 1 AND CASE item_kind
      WHEN 'insumo'  THEN insumo_id  IS NOT NULL
      WHEN 'produto' THEN product_id IS NOT NULL
      WHEN 'residuo' THEN residuo_id IS NOT NULL
      WHEN 'peca'    THEN peca_id    IS NOT NULL
    END
  ),
  CONSTRAINT uq_stock_lines_key UNIQUE NULLS NOT DISTINCT
    (item_kind, insumo_id, product_id, residuo_id, peca_id, line_id, marca, fornecedor_id, condicao_id, tamanho)
);

-- append-only ledger: balance = sum(entrada) - sum(saida) per (setor_id, stock_line_id)
CREATE TABLE stock_moves (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stock_line_id      int NOT NULL REFERENCES stock_lines (id) ON DELETE RESTRICT,
  unit_id            int NOT NULL REFERENCES units (id) ON DELETE RESTRICT,
  setor_id           int NOT NULL REFERENCES setores (id) ON DELETE RESTRICT,
  kind               move_kind NOT NULL,
  tipo               move_tipo NOT NULL,
  qty                numeric(14,4) NOT NULL CHECK (qty > 0),
  move_date          date NOT NULL,
  user_id            int REFERENCES users (id) ON DELETE SET NULL,
  user_name          varchar(160) NOT NULL,
  rt_id              int REFERENCES rts (id) ON DELETE CASCADE,
  production_id      int REFERENCES productions (id) ON DELETE CASCADE,
  chamado_id         int REFERENCES maq_chamados (id) ON DELETE SET NULL,
  transfer_id        bigint REFERENCES stock_moves (id) ON DELETE CASCADE,
  correcao_de        bigint REFERENCES stock_moves (id) ON DELETE CASCADE,
  motivo_tipo        motivo_tipo,
  motivo             text,
  obs                text,
  orig_kind          ponta_kind,
  orig_unit_id       int REFERENCES units (id) ON DELETE SET NULL,
  orig_setor_id      int REFERENCES setores (id) ON DELETE SET NULL,
  orig_fornecedor_id int REFERENCES fornecedores (id) ON DELETE SET NULL,
  orig_text          text,
  dest_kind          ponta_kind,
  dest_unit_id       int REFERENCES units (id) ON DELETE SET NULL,
  dest_setor_id      int REFERENCES setores (id) ON DELETE SET NULL,
  dest_fornecedor_id int REFERENCES fornecedores (id) ON DELETE SET NULL,
  dest_text          text,
  valor_unit         numeric(14,4),
  frete              numeric(14,2),
  doc_num            varchar(60),
  comprador_id       int REFERENCES users (id) ON DELETE SET NULL,
  comprador_nome     varchar(160),
  descarga_unit      numeric(14,4),
  comissao_unit      numeric(14,4),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_moves_setor_line    ON stock_moves (setor_id, stock_line_id);
CREATE INDEX idx_stock_moves_stock_line_id ON stock_moves (stock_line_id);
CREATE INDEX idx_stock_moves_production_id ON stock_moves (production_id);
CREATE INDEX idx_stock_moves_rt_id         ON stock_moves (rt_id);
CREATE INDEX idx_stock_moves_chamado_id    ON stock_moves (chamado_id);
CREATE INDEX idx_stock_moves_correcao_de   ON stock_moves (correcao_de);
CREATE INDEX idx_stock_moves_transfer_id   ON stock_moves (transfer_id);
CREATE INDEX idx_stock_moves_move_date     ON stock_moves (move_date);
CREATE INDEX idx_stock_moves_compra        ON stock_moves (motivo_tipo) WHERE motivo_tipo = 'compra';

-- one open count per stock
CREATE TABLE stock_conferencias (
  id              int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  setor_id        int NOT NULL UNIQUE REFERENCES setores (id) ON DELETE CASCADE,
  rascunho        boolean NOT NULL DEFAULT true,
  linhas          jsonb NOT NULL DEFAULT '[]'::jsonb,
  obs             text NOT NULL DEFAULT '',
  started_by      int REFERENCES users (id) ON DELETE SET NULL,
  started_by_name varchar(160) NOT NULL,
  updated_by_name varchar(160),
  started_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  lock_user_id    int REFERENCES users (id) ON DELETE SET NULL,
  lock_user_name  varchar(160),
  lock_until      timestamptz
);

-- "last count" per line per stock
CREATE TABLE stock_line_checks (
  setor_id      int NOT NULL REFERENCES setores (id) ON DELETE CASCADE,
  stock_line_id int NOT NULL REFERENCES stock_lines (id) ON DELETE CASCADE,
  checked_at    timestamptz NOT NULL DEFAULT now(),
  user_name     varchar(160) NOT NULL,
  diferenca     numeric(14,4) NOT NULL DEFAULT 0,
  ajustado      boolean NOT NULL DEFAULT false,
  PRIMARY KEY (setor_id, stock_line_id)
);

CREATE TABLE est_descarga (
  id        int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit_id   int NOT NULL REFERENCES units (id) ON DELETE CASCADE,
  insumo_id int NOT NULL REFERENCES insumos (id) ON DELETE CASCADE,
  valor     numeric(14,4), -- null = no unloading fee
  comissao  boolean NOT NULL DEFAULT false,
  CONSTRAINT uq_est_descarga UNIQUE (unit_id, insumo_id)
);

CREATE TABLE est_compradores (
  user_id    int PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  comissao   numeric(14,4) NOT NULL DEFAULT 0,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
`

/* §3.7 (what points at stock, tasks, config) */
const MAINTENANCE_STOCK = `
CREATE TABLE maq_chamado_pecas (
  id            int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chamado_id    int NOT NULL REFERENCES maq_chamados (id) ON DELETE CASCADE,
  peca_id       int NOT NULL REFERENCES maq_pecas (id) ON DELETE RESTRICT,
  setor_id      int NOT NULL REFERENCES setores (id) ON DELETE RESTRICT,
  qty           numeric(12,3) NOT NULL CHECK (qty > 0),
  stock_move_id bigint REFERENCES stock_moves (id) ON DELETE SET NULL
);
CREATE INDEX idx_maq_chamado_pecas_chamado_id ON maq_chamado_pecas (chamado_id);

CREATE TABLE maq_tarefas (
  id                 int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tipo               tarefa_tipo NOT NULL,
  titulo             varchar(160) NOT NULL,
  descricao          text NOT NULL DEFAULT '',
  data               date NOT NULL,
  hora               time,
  hora_fim           time,
  importancia        importancia,
  status             tarefa_status NOT NULL DEFAULT 'pendente',
  destino            tarefa_destino NOT NULL,
  responsavel_id     int REFERENCES users (id) ON DELETE SET NULL,
  responsavel_nome   varchar(160),
  unit_id            int REFERENCES units (id) ON DELETE SET NULL,
  maquina_id         int REFERENCES maq_maquinas (id) ON DELETE SET NULL,
  serie_id           int REFERENCES maq_tarefas (id) ON DELETE CASCADE, -- the first occurrence
  repeticao          repeticao,
  prazo_dias         int CHECK (prazo_dias BETWEEN 1 AND 365),
  criado_por         int REFERENCES users (id) ON DELETE SET NULL,
  criado_por_nome    varchar(160) NOT NULL DEFAULT '',
  iniciado_em        timestamptz,
  pausado_em         timestamptz,
  concluido_em       timestamptz,
  concluido_por_nome varchar(160),
  pausa_min          int NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_maq_tarefas_hora        CHECK (hora IS NULL OR hora_fim IS NULL OR hora_fim > hora),
  CONSTRAINT ck_maq_tarefas_importancia CHECK (tipo <> 'tarefa' OR importancia IS NOT NULL)
);
CREATE INDEX idx_maq_tarefas_data     ON maq_tarefas (data);
CREATE INDEX idx_maq_tarefas_serie_id ON maq_tarefas (serie_id);

CREATE TABLE maq_pausas (
  id                int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chamado_id        int REFERENCES maq_chamados (id) ON DELETE CASCADE,
  tarefa_id         int REFERENCES maq_tarefas (id) ON DELETE CASCADE,
  inicio            timestamptz NOT NULL DEFAULT now(),
  fim               timestamptz,
  motivo            motivo_pausa NOT NULL,
  obs               text NOT NULL DEFAULT '',
  user_id           int REFERENCES users (id) ON DELETE SET NULL,
  user_name         varchar(160) NOT NULL,
  retomado_por_nome varchar(160),
  CONSTRAINT ck_maq_pausas_ref CHECK (num_nonnulls(chamado_id, tarefa_id) = 1)
);
CREATE INDEX idx_maq_pausas_inicio     ON maq_pausas (inicio);
CREATE INDEX idx_maq_pausas_chamado_id ON maq_pausas (chamado_id);
CREATE INDEX idx_maq_pausas_tarefa_id  ON maq_pausas (tarefa_id);

-- single row
CREATE TABLE maq_config (
  id            smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  escala_min    int NOT NULL DEFAULT 30 CHECK (escala_min BETWEEN 16 AND 240),
  prazo_critica int NOT NULL DEFAULT 1  CHECK (prazo_critica BETWEEN 1 AND 365),
  prazo_alta    int NOT NULL DEFAULT 3  CHECK (prazo_alta BETWEEN 1 AND 365),
  prazo_media   int NOT NULL DEFAULT 7  CHECK (prazo_media BETWEEN 1 AND 365),
  prazo_baixa   int NOT NULL DEFAULT 15 CHECK (prazo_baixa BETWEEN 1 AND 365)
);
INSERT INTO maq_config DEFAULT VALUES;

CREATE TABLE maq_config_users (
  user_id int NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  papel   maq_config_papel NOT NULL,
  PRIMARY KEY (user_id, papel)
);
`

/* §3.6 */
const COSTING = `
-- single row
CREATE TABLE cus_config (
  id         smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  metodo     custo_metodo NOT NULL DEFAULT 'semanal',
  semanas    int NOT NULL DEFAULT 4 CHECK (semanas BETWEEN 1 AND 26),
  rateio     custo_rateio NOT NULL DEFAULT 'kg',
  indiretos  boolean NOT NULL DEFAULT true,
  alerta_pct numeric(6,2) NOT NULL DEFAULT 0 CHECK (alerta_pct BETWEEN 0 AND 500)
);
INSERT INTO cus_config DEFAULT VALUES;

CREATE TABLE cus_departamentos (
  id      int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name    varchar(80) NOT NULL,
  line_id int REFERENCES lines (id) ON DELETE SET NULL,
  active  boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX uq_cus_departamentos_name ON cus_departamentos (lower(name));

CREATE TABLE cus_indiretos (
  id              int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit_id         int NOT NULL REFERENCES units (id) ON DELETE RESTRICT,
  departamento_id int NOT NULL REFERENCES cus_departamentos (id) ON DELETE RESTRICT,
  competencia     char(7) NOT NULL CHECK (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  descricao       varchar(200) NOT NULL,
  valor           numeric(14,2) NOT NULL CHECK (valor > 0),
  user_id         int REFERENCES users (id) ON DELETE SET NULL,
  user_name       varchar(160) NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_cus_indiretos_competencia_unit ON cus_indiretos (competencia, unit_id);

CREATE TABLE cus_preco_linha (
  line_id  int PRIMARY KEY REFERENCES lines (id) ON DELETE CASCADE,
  impostos numeric(5,2) NOT NULL DEFAULT 0,
  despesas numeric(5,2) NOT NULL DEFAULT 0,
  margem   numeric(5,2) NOT NULL DEFAULT 0,
  CONSTRAINT ck_cus_preco_linha_total CHECK (impostos + despesas + margem < 100)
);

CREATE TABLE cus_preco_produto (
  product_id  int PRIMARY KEY REFERENCES products (id) ON DELETE CASCADE,
  preco_atual numeric(14,2)
);
`
