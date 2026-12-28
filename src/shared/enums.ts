// TS mirrors of the Postgres enums created by the baseline migration (MIGRATION §3.0).
// Change both together: a new value here needs `ALTER TYPE … ADD VALUE` in a migration.

const values = <const T extends readonly string[]>(...v: T) => v

export const INSUMO_CLASSIFICACOES = values('materia_prima', 'cavaco', 'componente')
export type InsumoClassificacao = (typeof INSUMO_CLASSIFICACOES)[number]

export const INSUMO_USOS_RENDIMENTO = values('nao', 'batata', 'gordura')
export type InsumoUsoRendimento = (typeof INSUMO_USOS_RENDIMENTO)[number]

/** Condição scope. */
export const ITEM_TIPOS = values('batata', 'componente', 'fardo', 'residuo', 'peca')
export type ItemTipo = (typeof ITEM_TIPOS)[number]

export const SETOR_TIPOS = values('producao', 'processo', 'residuos', 'manutencao')
export type SetorTipo = (typeof SETOR_TIPOS)[number]

export const RT_STATUSES = values('andamento', 'concluida')
export type RtStatus = (typeof RT_STATUSES)[number]

export const QUALIDADES = values('Excelente', 'Boa', 'Regular', 'Ruim')
export type Qualidade = (typeof QUALIDADES)[number]

/** Stored statuses only; the computed ones are not persisted. */
export const PLAN_STATUSES = values('planejado', 'incompleto', 'concluido')
export type PlanStatus = (typeof PLAN_STATUSES)[number]

export const ITEM_KINDS = values('insumo', 'produto', 'residuo', 'peca')
export type ItemKind = (typeof ITEM_KINDS)[number]

export const MOVE_KINDS = values('entrada', 'saida')
export type MoveKind = (typeof MOVE_KINDS)[number]

export const MOVE_TIPOS = values(
	'manual',
	'outro',
	'baixa_producao',
	'gordura_vazia',
	'entrada_producao',
	'transferencia',
	'correcao',
	'ajuste',
	'conferencia',
	'baixa_manutencao',
	'estorno_manutencao',
)
export type MoveTipo = (typeof MOVE_TIPOS)[number]

export const MOTIVO_TIPOS = values('compra', 'devolucao', 'ajuste', 'outro', 'consumo', 'venda', 'perda', 'devolucao_forn')
export type MotivoTipo = (typeof MOTIVO_TIPOS)[number]

export const PONTA_KINDS = values('setor', 'unidade', 'fabrica', 'fornecedor', 'producao', 'outro', 'venda')
export type PontaKind = (typeof PONTA_KINDS)[number]

export const TAMANHOS = values('G', 'M', 'P')
export type Tamanho = (typeof TAMANHOS)[number]

export const CONFERENCIA_TIPOS = values('insumos', 'fardos')
export type ConferenciaTipo = (typeof CONFERENCIA_TIPOS)[number]

export const CUSTO_METODOS = values('semanal', 'medio')
export type CustoMetodo = (typeof CUSTO_METODOS)[number]

export const CUSTO_RATEIOS = values('kg', 'fardos')
export type CustoRateio = (typeof CUSTO_RATEIOS)[number]

export const MAQUINA_SITUACOES = values('funcionando', 'parada')
export type MaquinaSituacao = (typeof MAQUINA_SITUACOES)[number]

export const URGENCIAS = values('baixa', 'media', 'alta', 'critica')
export type Urgencia = (typeof URGENCIAS)[number]

export const CHAMADO_STATUSES = values('aberto', 'confirmado', 'em_atendimento', 'pausado', 'finalizado', 'cancelado')
export type ChamadoStatus = (typeof CHAMADO_STATUSES)[number]

export const MOTIVOS_PAUSA = values('peca', 'outro_chamado', 'fim_turno', 'outro', 'reaberto')
export type MotivoPausa = (typeof MOTIVOS_PAUSA)[number]

export const TAREFA_TIPOS = values('tarefa', 'evento')
export type TarefaTipo = (typeof TAREFA_TIPOS)[number]

export const TAREFA_STATUSES = values('pendente', 'andamento', 'pausada', 'concluida')
export type TarefaStatus = (typeof TAREFA_STATUSES)[number]

export const IMPORTANCIAS = values('alta', 'media', 'baixa')
export type Importancia = (typeof IMPORTANCIAS)[number]

export const TAREFA_DESTINOS = values('usuario', 'perfil', 'todos')
export type TarefaDestino = (typeof TAREFA_DESTINOS)[number]

export const REPETICOES = values('diaria', 'semanal', 'mensal')
export type Repeticao = (typeof REPETICOES)[number]

export const MAQ_CONFIG_PAPEIS = values('responsavel_alt', 'alerta_compra')
export type MaqConfigPapel = (typeof MAQ_CONFIG_PAPEIS)[number]
