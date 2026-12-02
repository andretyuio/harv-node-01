require('dotenv').config();

const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

// Nenhuma chave escrita no codigo: so os nomes das variaveis de ambiente.
const db =
  process.env.SUPABASE_URL && process.env.SUPABASE_KEY
    ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY)
    : null;

app.use(express.json());

// CORS sem biblioteca extra: libera o app Next a chamar do navegador.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
});

// --- validacoes reutilizaveis -------------------------------------------

function ehInteiroPositivo(valor) {
  if (valor === null || valor === undefined || valor === '' || typeof valor === 'boolean') {
    return false;
  }
  const numero = Number(valor);
  return Number.isInteger(numero) && numero > 0;
}

function ehValorPositivo(valor) {
  if (valor === null || valor === undefined || valor === '' || typeof valor === 'boolean') {
    return false;
  }
  const numero = Number(valor);
  return Number.isFinite(numero) && numero > 0;
}

// Aceita apenas YYYY-MM-DD com mes 01-12 e dia existente no calendario.
function ehDataValida(texto) {
  if (typeof texto !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [ano, mes, dia] = texto.split('-').map(Number);
  if (mes < 1 || mes > 12) return false;
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  return (
    data.getUTCFullYear() === ano &&
    data.getUTCMonth() === mes - 1 &&
    data.getUTCDate() === dia
  );
}

// Aceita apenas YYYY-MM com mes 01-12.
function ehMesValido(texto) {
  if (typeof texto !== 'string' || !/^\d{4}-\d{2}$/.test(texto)) return false;
  const mes = Number(texto.slice(5, 7));
  return mes >= 1 && mes <= 12;
}

function ultimoDiaDoMes(ano, mes) {
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

// Erro do banco vira 500 com mensagem propria; o detalhe fica no log do servidor.
function responderErroBanco(res, contexto, error) {
  console.error(`[erro:${contexto}]`, error && (error.message || error));
  return res.status(500).json({ erro: 'erro_interno' });
}

app.get('/health', (req, res) => {
  res.status(200).json({ servico: 'financas-claudia', versao: '1.0.0' });
});

app.get('/status', (req, res) => {
  res.status(200).json({
    servico: 'financas-claudia',
    versao: '1.0.0',
    agora: new Date().toISOString(),
  });
});

app.post('/lancamentos', async (req, res) => {
  const {
    usuario_id,
    conta_id,
    categoria_id,
    tipo,
    valor,
    data_lancamento,
    descricao,
  } = req.body || {};

  const camposInvalidos = [];

  if (!ehInteiroPositivo(usuario_id)) camposInvalidos.push('usuario_id');
  if (!ehInteiroPositivo(conta_id)) camposInvalidos.push('conta_id');
  if (!ehInteiroPositivo(categoria_id)) camposInvalidos.push('categoria_id');
  if (tipo !== 'entrada' && tipo !== 'saida') camposInvalidos.push('tipo');
  if (!ehValorPositivo(valor)) camposInvalidos.push('valor');
  if (!ehDataValida(data_lancamento)) camposInvalidos.push('data_lancamento');
  if (typeof descricao !== 'string' || descricao.trim() === '') camposInvalidos.push('descricao');

  if (camposInvalidos.length > 0) {
    return res.status(400).json({ erro: 'campos_invalidos', campos: camposInvalidos });
  }

  if (!db) {
    return responderErroBanco(res, 'lancamentos:sem-conexao', 'Supabase nao configurado');
  }

  try {
    const { data, error } = await db
      .from('lancamentos')
      .insert({
        usuario_id: Number(usuario_id),
        conta_id: Number(conta_id),
        categoria_id: Number(categoria_id),
        tipo,
        valor: Number(valor),
        data_lancamento,
        descricao,
      })
      .select('lancamento_id')
      .single();

    if (error) {
      return responderErroBanco(res, 'lancamentos:insert', error);
    }

    return res.status(201).json({ criado: true, lancamento_id: data.lancamento_id });
  } catch (erro) {
    return responderErroBanco(res, 'lancamentos:excecao', erro);
  }
});

app.get('/transacoes', async (req, res) => {
  const { mes } = req.query;

  if (!ehMesValido(mes)) {
    return res.status(400).json({ erro: 'mes_invalido' });
  }

  if (!db) {
    return responderErroBanco(res, 'transacoes:sem-conexao', 'Supabase nao configurado');
  }

  const ano = Number(mes.slice(0, 4));
  const numeroMes = Number(mes.slice(5, 7));
  const inicio = `${mes}-01`;
  const fim = `${mes}-${String(ultimoDiaDoMes(ano, numeroMes)).padStart(2, '0')}`;

  try {
    const { data, error } = await db
      .from('lancamentos')
      .select('lancamento_id, tipo, valor, data_lancamento, descricao')
      .eq('usuario_id', 1)
      .gte('data_lancamento', inicio)
      .lte('data_lancamento', fim)
      .order('data_lancamento', { ascending: true });

    if (error) {
      return responderErroBanco(res, 'transacoes:select', error);
    }

    const lancamentos = (data || []).map((linha) => ({
      ...linha,
      valor: Number(linha.valor),
    }));

    const totais = { entrada: 0, saida: 0 };
    for (const linha of lancamentos) {
      if (linha.tipo === 'entrada' || linha.tipo === 'saida') {
        totais[linha.tipo] += linha.valor;
      }
    }

    return res.status(200).json({
      mes,
      usuario_id: 1,
      quantidade: lancamentos.length,
      totais: {
        entrada: Number(totais.entrada.toFixed(2)),
        saida: Number(totais.saida.toFixed(2)),
        saldo: Number((totais.entrada - totais.saida).toFixed(2)),
      },
      lancamentos,
    });
  } catch (erro) {
    return responderErroBanco(res, 'transacoes:excecao', erro);
  }
});

// --- conversoes do formato do Tally -------------------------------------

// "1.250,80" -> 1250.8 | "1250.80" -> 1250.8 | "1,250.80" -> 1250.8
function converterValorTally(texto) {
  if (typeof texto === 'number') return texto;
  if (typeof texto !== 'string') return NaN;

  let limpo = texto.trim().replace(/[R$\s]/g, '');
  if (limpo === '') return NaN;

  const temVirgula = limpo.includes(',');
  const temPonto = limpo.includes('.');

  if (temVirgula && temPonto) {
    // o separador que aparece por ultimo e o decimal
    if (limpo.lastIndexOf(',') > limpo.lastIndexOf('.')) {
      limpo = limpo.replace(/\./g, '').replace(',', '.');
    } else {
      limpo = limpo.replace(/,/g, '');
    }
  } else if (temVirgula) {
    limpo = limpo.replace(',', '.');
  }

  return Number(limpo);
}

// "05/05/2025" -> "2025-05-05" | "2025-05-05" -> "2025-05-05"
function converterDataTally(texto) {
  if (typeof texto !== 'string') return null;
  const limpo = texto.trim();

  const br = limpo.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;

  if (/^\d{4}-\d{2}-\d{2}$/.test(limpo)) return limpo;

  return null;
}

// "05/05/2025" ou "2025-05-05T00:55:36.000Z" -> "2025-05-05"
function converterDataISO(texto) {
  if (typeof texto !== 'string') return null;
  const iso = texto.match(/^(\d{4}-\d{2}-\d{2})T/);
  if (iso) return iso[1];
  return converterDataTally(texto);
}

// "Descrição" -> "descricao" (minusculo, sem acento)
function normalizarLabel(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

// O Tally manda fields como ARRAY de { key, label, type, value, options }.
// Devolve o value do campo cujo label bate (ou null).
function valorDoCampo(fields, labelProcurado) {
  if (!Array.isArray(fields)) return null;
  const alvo = normalizarLabel(labelProcurado);
  const campo = fields.find((f) => normalizarLabel(f && f.label) === alvo);
  return campo ? campo.value : null;
}

// Dropdown vem como array de ids; o texto legivel esta em options.
function textoDoDropdown(campo) {
  if (!campo) return null;
  const valor = campo.value;
  const id = Array.isArray(valor) ? valor[0] : valor;
  if (id === null || id === undefined) return null;

  const opcoes = Array.isArray(campo.options) ? campo.options : [];
  const opcao = opcoes.find((o) => o && o.id === id);
  return opcao ? opcao.text : String(id);
}

function campoPorLabel(fields, labelProcurado) {
  if (!Array.isArray(fields)) return null;
  const alvo = normalizarLabel(labelProcurado);
  return fields.find((f) => normalizarLabel(f && f.label) === alvo) || null;
}

// "Entrada" -> "entrada" | "Saída" -> "saida"
function normalizarTipo(texto) {
  const limpo = normalizarLabel(texto);
  if (limpo === 'entrada') return 'entrada';
  if (limpo === 'saida') return 'saida';
  return null;
}

app.post('/webhooks/tally', async (req, res) => {
  const corpo = req.body || {};
  const dados = corpo.data || {};
  const fields = dados.fields;

  const submissionId = dados.submissionId || dados.responseId;

  const campoValor = campoPorLabel(fields, 'Valor');
  const campoDescricao = campoPorLabel(fields, 'Descrição');
  const campoTipo = campoPorLabel(fields, 'Tipo de lançamento');
  const campoData = campoPorLabel(fields, 'Data');

  const valor = converterValorTally(campoValor ? campoValor.value : null);
  const descricao =
    campoDescricao && typeof campoDescricao.value === 'string'
      ? campoDescricao.value.trim()
      : '';

  // O formulario nao tem campo de data: usa a data de envio do Tally.
  const dataLancamento =
    converterDataISO(campoData ? campoData.value : null) ||
    converterDataISO(dados.createdAt) ||
    converterDataISO(corpo.createdAt);

  const tipo = normalizarTipo(textoDoDropdown(campoTipo)) || 'saida';

  const camposInvalidos = [];
  if (typeof submissionId !== 'string' || submissionId.trim() === '') {
    camposInvalidos.push('submissionId');
  }
  if (!Number.isFinite(valor) || valor <= 0) camposInvalidos.push('valor');
  if (!ehDataValida(dataLancamento)) camposInvalidos.push('data');
  if (descricao === '') camposInvalidos.push('descricao');

  if (camposInvalidos.length > 0) {
    return res.status(400).json({ erro: 'campos_invalidos', campos: camposInvalidos });
  }

  if (!db) {
    return responderErroBanco(res, 'webhook-tally:sem-conexao', 'Supabase nao configurado');
  }

  try {
    // upsert com onConflict: o indice unico em submissao_tally decide.
    // ignoreDuplicates -> ON CONFLICT DO NOTHING; reenvio nao cria linha nova.
    const { data, error } = await db
      .from('lancamentos')
      .upsert(
        {
          usuario_id: 1,
          conta_id: 1,
          categoria_id: 1,
          tipo,
          valor,
          data_lancamento: dataLancamento,
          descricao,
          submissao_tally: submissionId,
        },
        { onConflict: 'submissao_tally', ignoreDuplicates: true }
      )
      .select('lancamento_id');

    if (error) {
      return responderErroBanco(res, 'webhook-tally:upsert', error);
    }

    const duplicado = !data || data.length === 0;

    return res.status(201).json({
      duplicado,
      lancamento_id: duplicado ? null : data[0].lancamento_id,
    });
  } catch (erro) {
    return responderErroBanco(res, 'webhook-tally:excecao', erro);
  }
});

// Rota inexistente responde JSON, nao HTML do Express.
app.use((req, res) => {
  res.status(404).json({ erro: 'rota_nao_encontrada' });
});

// Qualquer erro nao tratado tambem responde JSON, sem vazar detalhe interno.
app.use((erro, req, res, next) => {
  console.error('[erro:nao-tratado]', erro && (erro.message || erro));
  if (res.headersSent) return next(erro);
  return res.status(500).json({ erro: 'erro_interno' });
});

app.listen(PORT, () => {
  console.log(`financas-claudia rodando na porta ${PORT}`);
});